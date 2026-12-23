// The chat against a fake ACP agent: approval levels, stopping, permission
// requests and the agent process ending with the chat.
import test from "node:test";
import assert from "node:assert/strict";

const commands = [];
globalThis.window = {
  addEventListener() {}, removeEventListener() {},
  __TAURI_INTERNALS__: {
    invoke: async (command, args) => {
      const inner = command === "core" ? args.command : command;
      commands.push(inner);
      return inner === "modules" ? [{ id: "m1", name: "Algebra" }] : "m2";
    },
  },
};

const { answer, chat, newChat, send, setAgentHost, setAgentRuntime, stop } = await import("../src/lib/agent/chat.ts");
const { setAgentSettings } = await import("../src/lib/agent/settings.ts");

/** An agent that answers each prompt by making the given calls in order. */
function fakeAgent(calls) {
  const fake = { results: [], stopped: 0, started: 0 };
  fake.runtime = {
    probe: async () => ({ state: "ready" }),
    install: async () => {},
    async connect(_agent, onEvent) {
      fake.started++;
      let next = 1000;
      const waiting = new Map();
      const write = message => onEvent({ type: "line", line: JSON.stringify({ jsonrpc: "2.0", ...message }) });
      const ask = (method, params) => new Promise(resolve => { const id = next++; waiting.set(id, resolve); write({ id, method, params }); });
      const respond = (id, result) => write({ id, result });
      return {
        cwd: "/empty",
        stop: async () => { fake.stopped++; },
        async send(line) {
          const message = JSON.parse(line);
          if (!message.method) return waiting.get(message.id)?.(message.result);
          if (message.method === "initialize") respond(message.id, { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { acp: true } } });
          else if (message.method === "session/new") { fake.session = message.params; respond(message.id, { sessionId: "s1" }); }
          else if (message.method === "session/set_mode") { fake.mode = message.params.modeId; respond(message.id, {}); }
          else if (message.method === "session/prompt") void (async () => {
            for (const [name, args] of calls) {
              if (name === "permission") {
                fake.results.push(await ask("session/request_permission", { sessionId: "s1", toolCall: { toolCallId: "x", title: "Bash" }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] }));
                continue;
              }
              const reply = await ask("mcp/message", { serverId: "memnoter-1", requestId: String(next), method: "tools/call", params: { name, arguments: args } });
              fake.results.push(reply.result.content[0].text);
            }
            respond(message.id, { stopReason: "end_turn" });
          })();
        },
      };
    },
  };
  return fake;
}

setAgentHost({ liveNote: () => null, context: () => ({ page: "/" }), open: async () => {} });

const until = async done => { for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(done()); };
const pending = () => chat.state.messages.find(message => message.type === "approval" && message.state === "pending");

const create = ["create_module", { name: "New" }];
const rename = ["rename_module", { moduleId: "m1", name: "Other" }];

async function run(level, calls, decide) {
  newChat();
  commands.length = 0;
  setAgentSettings({ enabled: true, approval: level });
  const fake = fakeAgent(calls);
  setAgentRuntime(fake.runtime);
  const turn = send("go");
  let asked = 0;
  while (chat.state.status !== "idle") {
    const request = pending();
    if (request) { asked++; decide(request); }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await turn;
  return { fake, asked, ran: commands.filter(command => command === "create_module" || command === "rename_module") };
}

test("each approval level asks for exactly its changes", async () => {
  for (const [level, expected] of [["all", 2], ["delete", 1], ["never", 0]]) {
    const { asked, ran, fake } = await run(level, [create, rename], request => answer(request.id, true));
    assert.equal(asked, expected, level);
    assert.deepEqual(ran, ["create_module", "rename_module"]);
    assert.equal(fake.mode, "default");
    assert.deepEqual(fake.session._meta.claudeCode.options.tools, []);
    assert.deepEqual(fake.session._meta.claudeCode.options.settingSources, []);
  }
});

test("a denied change does not happen and says so", async () => {
  const { ran, fake } = await run("delete", [rename], request => answer(request.id, false));
  assert.deepEqual(ran, []);
  assert.match(fake.results[0], /denied/);
});

test("stopping denies what is waiting and refuses later changes", async () => {
  const { ran, fake } = await run("delete", [rename, create], () => stop());
  await until(() => fake.results.length === 2);
  assert.deepEqual(ran, []);
  assert.match(fake.results[1], /stopped/);
});

test("permission requests for other tools are rejected", async () => {
  const { fake } = await run("never", [["permission"]], () => {});
  assert.deepEqual(fake.results[0].outcome, { outcome: "selected", optionId: "no" });
});

test("a new chat and turning the feature off end the agent process", async () => {
  const { fake } = await run("never", [], () => {});
  assert.equal(fake.stopped, 0);
  setAgentSettings({ enabled: false });
  await until(() => fake.stopped === 1);
  assert.equal(chat.state.messages.length, 0);
});
