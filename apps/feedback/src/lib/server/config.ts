// Server configuration. Errors name the variable that is wrong and never its value.
export type AuthMode = "bridge" | "email";

export interface Config {
  brand: string;
  label: string;
  teamKey: string | null;
  authMode: AuthMode;
  reviewRequired: boolean;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  cookieKey: string;
  storeKey: string;
  identitySecret: string;
  setupSecret: string;
  authUrl: string;
  bridgePublicKey: string;
  emailFrom: string;
  devReturnCode: boolean;
  /** The team's mailbox: mail that is not filed in Linear is forwarded here. */
  replyTo: string;
  /** Where people's answers go. Empty: they go to the mailbox. */
  answerAddress: string;
  /** Emails sent earlier answer to one address per thread under this one. */
  replyInbox: string;
  /** Whether a new email to the answer address opens an issue. */
  emailIssues: boolean;
  webhookSecret: string;
  /** The sync server's public key, which vouches for a signed-in person's address. Empty: off. */
  accountKey: string;
  /** Local development only: emails are posted here instead of sent. */
  testMailUrl: string;
  /** Whether the team can answer people by email from Linear. */
  replies: boolean;
  /** How long after a comment, or its last edit, before it is emailed. */
  replyDelayMs: number;
  replyGreeting: string;
  replySignoff: string;
  linearApiUrl: string;
  maxVideoMb: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const LINEAR_API_URL = "https://api.linear.app/graphql";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function url(name: string, value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${name} must be a full URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConfigError(`${name} must be an http or https URL`);
  }
  return parsed;
}

function key32(name: string, value: string) {
  if (Buffer.from(value, "base64").length !== 32) {
    throw new ConfigError(`${name} must be 32 random bytes, base64 encoded`);
  }
}

export function readConfig(
  env: Record<string, string | undefined>,
  { hosted }: { hosted: boolean },
): Config {
  const read = (name: string) => (env[name] ?? "").trim();

  const authMode = read("AUTH_MODE") || "bridge";
  if (authMode !== "bridge" && authMode !== "email") {
    throw new ConfigError("AUTH_MODE must be bridge or email");
  }
  const review = read("REQUIRE_REVIEW") || "false";
  if (review !== "true" && review !== "false") {
    throw new ConfigError("REQUIRE_REVIEW must be true or false");
  }
  const teamKey = read("LINEAR_TEAM_KEY");
  if (teamKey && !/^[A-Z0-9]{1,10}$/.test(teamKey)) {
    throw new ConfigError("LINEAR_TEAM_KEY must be a team key such as ENG");
  }

  const required = new Set<string>();
  // A Worker cannot generate or persist these itself.
  if (hosted) {
    for (const name of ["PUBLIC_BASE_URL", "PUBLIC_CLIENT_ID", "CLIENT_TOKEN", "COOKIE_ENCRYPTION_KEY", "STORE_FILE_ENCRYPTION_KEY"]) {
      required.add(name);
    }
  }
  if (authMode === "email") {
    for (const name of ["PUBLIC_BASE_URL", "COOKIE_ENCRYPTION_KEY", "STORE_FILE_ENCRYPTION_KEY", "IDENTITY_SECRET", "EMAIL_FROM"]) {
      required.add(name);
    }
  }
  const missing = [...required].filter((name) => !read(name));
  if (missing.length) throw new ConfigError(`Missing configuration: ${missing.join(", ")}`);

  const baseUrl = read("PUBLIC_BASE_URL");
  const base = baseUrl ? url("PUBLIC_BASE_URL", baseUrl) : null;
  for (const name of ["COOKIE_ENCRYPTION_KEY", "STORE_FILE_ENCRYPTION_KEY"]) {
    if (read(name)) key32(name, read(name));
  }
  for (const name of ["IDENTITY_SECRET", "SETUP_SECRET"]) {
    if (read(name) && read(name).length < 16) {
      throw new ConfigError(`${name} must be at least 16 characters`);
    }
  }
  if (read("AUTH_URL")) url("AUTH_URL", read("AUTH_URL"));

  // Linear's plan limits also apply: the Free plan stops at 10 MB per file.
  const maxVideoMb = Number(read("MAX_VIDEO_MB") || "50");
  // Cloudflare itself refuses request bodies much over 100 MB.
  if (!Number.isInteger(maxVideoMb) || maxVideoMb < 1 || maxVideoMb > 95) {
    throw new ConfigError("MAX_VIDEO_MB must be a whole number from 1 to 95");
  }

  const devReturnCode = read("DEV_RETURN_CODE") === "1";
  if (devReturnCode && !(base && LOOPBACK.has(base.hostname))) {
    throw new ConfigError("DEV_RETURN_CODE only works when PUBLIC_BASE_URL is on localhost");
  }
  const override = read("LINEAR_TEST_API_URL");
  if (override && !LOOPBACK.has(url("LINEAR_TEST_API_URL", override).hostname)) {
    // Otherwise the override could send the workspace token somewhere else.
    throw new ConfigError("LINEAR_TEST_API_URL is for tests and must point to localhost");
  }

  const replyTo = read("EMAIL_REPLY_TO");
  if (replyTo && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(replyTo)) {
    throw new ConfigError("EMAIL_REPLY_TO must be an email address");
  }
  // Mail forwarded to an address that leads back here would go round for ever.
  const mailbox = replyTo.toLowerCase().replace(/\+[^@]*@/, "@");
  const received = (name: string) => {
    const address = read(name).toLowerCase();
    if (address && !/^[^\s@<>+]+@[^\s@<>+]+\.[^\s@<>+]+$/.test(address)) {
      throw new ConfigError(`${name} must be an email address without a +`);
    }
    if (address && address === mailbox) throw new ConfigError(`${name} and EMAIL_REPLY_TO must be different addresses`);
    return address;
  };
  const answerAddress = received("ANSWER_ADDRESS");
  const replyInbox = received("REPLY_INBOX");
  const emailIssues = read("EMAIL_ISSUES") || "false";
  if (emailIssues !== "true" && emailIssues !== "false") throw new ConfigError("EMAIL_ISSUES must be true or false");
  const webhookSecret = read("LINEAR_WEBHOOK_SECRET");
  if (webhookSecret && webhookSecret.length < 16) {
    throw new ConfigError("LINEAR_WEBHOOK_SECRET must be at least 16 characters");
  }
  const accountKey = read("ACCOUNT_VERIFICATION_KEY");
  if (accountKey && !accountKey.includes("BEGIN PUBLIC KEY")) {
    throw new ConfigError("ACCOUNT_VERIFICATION_KEY must be a PEM public key");
  }
  const testMailUrl = read("EMAIL_TEST_URL");
  if (testMailUrl && !LOOPBACK.has(url("EMAIL_TEST_URL", testMailUrl).hostname)) {
    throw new ConfigError("EMAIL_TEST_URL is for tests and must point to localhost");
  }

  const replyDelay = Number(read("REPLY_DELAY_SECONDS") || "10");
  if (!Number.isInteger(replyDelay) || replyDelay < 0 || replyDelay > 3600) {
    throw new ConfigError("REPLY_DELAY_SECONDS must be a whole number from 0 to 3600");
  }

  return {
    brand: read("BRAND_NAME") || "Needline",
    label: read("LABEL_NAME") || "needline",
    teamKey: teamKey || null,
    authMode,
    reviewRequired: review === "true",
    baseUrl: baseUrl.replace(/\/$/, ""),
    clientId: read("PUBLIC_CLIENT_ID"),
    clientSecret: read("CLIENT_TOKEN"),
    cookieKey: read("COOKIE_ENCRYPTION_KEY"),
    storeKey: read("STORE_FILE_ENCRYPTION_KEY"),
    identitySecret: read("IDENTITY_SECRET") || read("COOKIE_ENCRYPTION_KEY"),
    setupSecret: read("SETUP_SECRET"),
    authUrl: read("AUTH_URL"),
    bridgePublicKey: env.JWT_ENCRYPTION_PUBLIC_KEY ?? "",
    emailFrom: read("EMAIL_FROM"),
    devReturnCode,
    replyTo,
    answerAddress,
    replyInbox,
    emailIssues: emailIssues === "true",
    webhookSecret,
    accountKey,
    testMailUrl,
    // Only a Worker has an email binding, and only a team key says which issues count.
    replies: !!(teamKey && replyTo && webhookSecret && read("EMAIL_FROM") && (hosted || testMailUrl)),
    replyDelayMs: replyDelay * 1000,
    replyGreeting: read("REPLY_GREETING") || "Hi,",
    replySignoff: read("REPLY_SIGNOFF") || "Best wishes,",
    linearApiUrl: override || LINEAR_API_URL,
    maxVideoMb,
  };
}
