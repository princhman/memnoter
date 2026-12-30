// Runs the Memnoter portal locally against a mock Linear. Nothing leaves this machine.
//   pnpm run dev:mock
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encryptRecord } from "../src/lib/server/store/encryption.ts";
import { MockLinear, serveMockLinear } from "./mock-linear.ts";

const portalPort = Number(process.env.PORTAL_PORT ?? 5180);
const mockPort = Number(process.env.MOCK_PORT ?? 4310);
const origin = `http://localhost:${portalPort}`;
// Each port has its own, so a second copy does not wipe the first one’s.
const dataDir = join(process.cwd(), ".mock-data", String(portalPort));
const storeKey = randomBytes(32).toString("base64");

const mock = new MockLinear(`http://127.0.0.1:${mockPort}`);
mock.issueLabels.push({ id: "label-public", name: "public" });
const sample: [string, string, number][] = [
  ["Sync flashcards between my phone and laptop", "started", 14],
  ["Draw on top of imported PDFs with Apple Pencil", "started", 9],
  ["Export a module as a printable PDF", "unstarted", 11],
  ["Import decks from Anki with their review history", "backlog", 23],
  ["Audio cards for language practice", "backlog", 4],
  ["Dark mode for the PDF viewer", "completed", 17],
  ["Keyboard shortcut to hide a selection as a cloze", "completed", 6],
];
if (!process.env.MOCK_EMPTY) {
  for (const [title, stateType, votes] of sample) {
    const issue = mock.addIssue({ title, stateType, labels: ["public"] });
    for (let vote = 0; vote < votes; vote++) mock.addNeed({ issueId: issue.id });
  }
}

// Pretend an operator has already connected Linear.
await rm(dataDir, { recursive: true, force: true });
await mkdir(dataDir, { recursive: true });
const token = { accessToken: "mock-access", refreshToken: "mock-refresh", expiresAt: "2999-01-01T00:00:00.000Z" };
await writeFile(join(dataDir, "token.txt"), encryptRecord(token, storeKey), { mode: 0o600 });
await writeFile(join(dataDir, "settings.txt"), encryptRecord({ teamId: "team-mem", labelId: "label-public" }, storeKey), { mode: 0o600 });

const webhookSecret = "local-webhook-secret";
const identitySecret = "local-identity-secret";
const answerAddress = "support@memnoter.com";
const server = await serveMockLinear(mock, mockPort, "public", { origin, webhookSecret, answerAddress });
const vite = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "dev", "--port", String(portalPort), "--strictPort"], {
  stdio: "inherit",
  env: {
    ...process.env,
    PUBLIC_BASE_URL: origin,
    PUBLIC_CLIENT_ID: "mock-client",
    CLIENT_TOKEN: "mock-secret",
    BRAND_NAME: "Memnoter",
    LABEL_NAME: "public",
    LINEAR_TEAM_KEY: "MEM",
    AUTH_MODE: "email",
    REQUIRE_REVIEW: process.env.REQUIRE_REVIEW ?? "true",
    EMAIL_FROM: answerAddress,
    ANSWER_ADDRESS: answerAddress,
    EMAIL_ISSUES: "true",
    EMAIL_REPLY_TO: "hello@memnoter.com",
    REPLY_INBOX: "replies@memnoter.com",
    LINEAR_WEBHOOK_SECRET: webhookSecret,
    // Sign-in codes are shown on screen; replies are caught by the mock.
    EMAIL_TEST_URL: `http://127.0.0.1:${mockPort}/mock/mail`,
    DEV_RETURN_CODE: "1",
    LINEAR_TEST_API_URL: `http://127.0.0.1:${mockPort}/graphql`,
    COOKIE_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    STORE_FILE_ENCRYPTION_KEY: storeKey,
    IDENTITY_SECRET: identitySecret,
    SETUP_SECRET: "local-setup-secret",
    DATA_DIR: dataDir,
  },
});
console.log(`Portal ${origin}
Mock Linear http://127.0.0.1:${mockPort}/mock/state
Reply as the owner: curl -X POST --data-binary 'Thanks, fixed.' 'http://127.0.0.1:${mockPort}/mock/reply?issue=MEM-8'
Answer as the person: curl -X POST --data-binary 'Still broken.' 'http://127.0.0.1:${mockPort}/mock/answer?issue=MEM-8&photo=1'
Write to support: curl -X POST --data-binary 'Cards vanish.' 'http://127.0.0.1:${mockPort}/mock/new?from=ana@example.com&subject=Sync'
Caught emails: http://127.0.0.1:${mockPort}/mock/mail (newest as a page: /mock/mail/latest)
The app’s messages: ${origin}/api/messages (Authorization: Bearer and any 43 base64url characters)`);
const stop = () => {
  vite.kill("SIGTERM");
  server.close();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
vite.on("exit", (code) => {
  server.close();
  process.exit(code ?? 0);
});
