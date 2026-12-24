// The ACP client. Tauri only runs the adapter and relays its JSON lines.
import { client, methods } from "@agentclientprotocol/sdk";
import { Channel, invoke } from "@tauri-apps/api/core";
import { handleMcp, INSTRUCTIONS, type ToolHooks } from "./mcp.ts";
import type { AgentId } from "./settings.ts";

export type TransportEvent = { type: "line"; line: string } | { type: "exit"; code: number | null; stderr: string };
export type Probe = { state: "ready" | "cli-missing" | "cli-old" | "node-missing" | "not-installed"; version?: string; minimum?: string };
export type Runtime = {
  probe: (agent: AgentId) => Promise<Probe>;
  install: (agent: AgentId) => Promise<void>;
  /** Ends every window's agents. */
  stopAll?: () => Promise<void>;
  /** Past chats on this device: a line of metadata each, and the transcript. */
  chats: {
    list: () => Promise<string[]>;
    read: (id: string) => Promise<string | null>;
    write: (id: string, meta: string, body: string) => Promise<void>;
    delete: (id: string) => Promise<void>;
  };
  /** A window has one agent. `aside` starts another for a side job, stopping neither. */
  connect: (agent: AgentId, onEvent: (event: TransportEvent) => void, aside?: boolean) => Promise<{ cwd: string; send: (line: string) => Promise<void>; stop: () => Promise<void> }>;
};

export const tauriRuntime: Runtime = {
  probe: agent => invoke<Probe>("agent_probe", { agent }),
  install: agent => invoke("agent_install", { agent }),
  chats: {
    list: () => invoke<string[]>("agent_chat_list"),
    read: id => invoke<string | null>("agent_chat_read", { id }),
    write: (id, meta, body) => invoke("agent_chat_write", { id, meta, body }),
    delete: id => invoke("agent_chat_delete", { id }),
  },
  stopAll: () => invoke("agent_stop_all"),
  async connect(agent, onEvent, aside = false) {
    const events = new Channel<TransportEvent>();
    events.onmessage = onEvent;
    const [id, cwd] = await invoke<[number, string]>("agent_start", { agent, aside, events });
    return { cwd, send: line => invoke("agent_send", { id, line }), stop: () => invoke("agent_stop", { id }) };
  },
};

export type ModelChoice = { id: string; current: string; options: { value: string; name: string }[] };

export class AgentExit extends Error {
  stderr: string;
  constructor(stderr: string) { super("The agent stopped."); this.stderr = stderr; }
}

// Claude's built-in tools, settings, hooks, plugins and other servers stay off.
export const CLAUDE_OPTIONS = {
  tools: [], settingSources: [], strictMcpConfig: true, allowedTools: ["mcp__memnoter"],
  allowDangerouslySkipPermissions: false, skills: [], plugins: [],
};

function modelChoice(configOptions: any[] | null | undefined): ModelChoice | undefined {
  const option = configOptions?.find(option => option.id === "model" || option.category === "model");
  if (!option?.options) return;
  const options = option.options.flatMap((entry: any) => entry.options ?? [entry]);
  return { id: option.id, current: option.currentValue, options: options.map(({ value, name }: any) => ({ value, name })) };
}

export type SessionHandlers = { text: (chunk: string) => void; closed: () => void };

// The adapter process and the protocol over it, without any conversation.
async function openConnection(agent: AgentId, runtime: Runtime, onUpdate: (update: any) => void, onClosed: () => void, hooks?: ToolHooks, aside?: boolean) {
  let exit: AgentExit | undefined;
  let input!: ReadableStreamDefaultController<any>;
  let ended = false;
  const readable = new ReadableStream<any>({ start: controller => { input = controller; } });
  const end = () => { if (!ended) { ended = true; input.close(); } };
  const transport = await runtime.connect(agent, event => {
    if (event.type === "line") {
      if (ended) return;
      try { input.enqueue(JSON.parse(event.line)); } catch { /* Not a protocol line. */ }
      return;
    }
    exit = new AgentExit(event.stderr);
    end();
    onClosed();
  }, aside);
  // Tool calls seen so far, to tell ours apart when Codex asks to run one.
  const calls = new Map<string, unknown>();
  const connection = client({ name: "memnoter" })
    .onNotification(methods.client.session.update, ({ params }) => {
      const update = params.update as any;
      if ((update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && update.rawInput) calls.set(update.toolCallId, update.rawInput.server);
      onUpdate(update);
    })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      // Claude's Memnoter tools are allowed up front, so anything it asks for is not ours.
      const ours = agent === "codex" && (params as any)._meta?.is_mcp_tool_approval === true && calls.get(params.toolCall.toolCallId) === "memnoter";
      const option = params.options.find(option => option.kind === (ours ? "allow_once" : "reject_once"));
      return { outcome: option ? { outcome: "selected" as const, optionId: option.optionId } : { outcome: "cancelled" as const } };
    })
    .onRequest("mcp/message", (params: unknown) => params as { method: string; params?: unknown }, ({ params }) =>
      hooks ? handleMcp(hooks, params.method, params.params) : { error: { code: -32601, message: "No tools here" } })
    .connect({ readable, writable: new WritableStream<any>({ write: message => transport.send(JSON.stringify(message)) }) });

  const request = async <T = any>(method: string, params: unknown): Promise<T> => {
    try { return await connection.agent.request(method as never, params as never) as T; }
    catch (error) { throw exit ?? error; }
  };
  const close = async () => {
    end();
    await transport.stop().catch(() => {});
  };
  try {
    const initialized = await request("initialize", {
      protocolVersion: 1, clientInfo: { name: "memnoter", version: "1" },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    return {
      request, close, cwd: transport.cwd,
      notify: (method: string, params: unknown) => connection.agent.notify(method as never, params as never),
      capabilities: initialized.agentCapabilities as { mcpCapabilities?: { acp?: boolean }; loadSession?: boolean; sessionCapabilities?: { resume?: object; delete?: object } } | undefined,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

const isSignedOut = (error: unknown) => (error as { code?: number }).code === -32000;

/** `resume` is the agent's session of an earlier chat; `resumed` is false when it no longer has it. */
export async function openSession(agent: AgentId, runtime: Runtime, hooks: ToolHooks, handlers: SessionHandlers, resume?: string) {
  // Loading a session replays it, and the chat already shows it.
  let live = false;
  const connection = await openConnection(agent, runtime, update => {
    if (live && update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") handlers.text(update.content.text);
  }, handlers.closed, hooks);
  const { request, close, capabilities } = connection;
  try {
    if (!capabilities?.mcpCapabilities?.acp) throw new Error("This agent version cannot use Memnoter's tools. Update it and try again.");
    const setup = {
      cwd: connection.cwd,
      mcpServers: [{ type: "acp", name: "memnoter", serverId: "memnoter-1" }],
      ...agent === "claude" && { _meta: { systemPrompt: INSTRUCTIONS, claudeCode: { options: CLAUDE_OPTIONS } } },
    };
    let sessionId = "", configOptions: any[] | undefined, resumed = false;
    const method = capabilities.sessionCapabilities?.resume ? "session/resume" : capabilities.loadSession ? "session/load" : undefined;
    if (resume && method) {
      try {
        configOptions = (await request(method, { ...setup, sessionId: resume }))?.configOptions;
        sessionId = resume;
        resumed = true;
      } catch (error) {
        if (error instanceof AgentExit || isSignedOut(error)) throw error;
      }
    }
    if (!resumed) {
      const created = await request("session/new", setup);
      sessionId = created.sessionId;
      configOptions = created.configOptions;
    }
    // Never start in an automatic mode, whatever the user's own settings say.
    await request("session/set_mode", { sessionId, modeId: agent === "claude" ? "default" : "read-only" });
    live = true;
    let model = modelChoice(configOptions);
    // Codex takes no system prompt, so the first message of a new session carries it.
    let first = !resumed;
    return {
      sessionId, resumed,
      model: () => model,
      async setModel(value: string) {
        const response = await request("session/set_config_option", { sessionId, configId: model!.id, value });
        model = modelChoice(response.configOptions) ?? { ...model!, current: value };
      },
      async prompt(context: string, message: string) {
        const lead = agent === "codex" && first ? `${INSTRUCTIONS}\n\n${context}` : context;
        first = false;
        const response = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: lead }, { type: "text", text: message }] });
        return response.stopReason as string;
      },
      cancel: () => connection.notify("session/cancel", { sessionId }),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Removes the agent's own copy of a chat. False when it cannot. A hung agent is stopped after `limit`. */
export async function deleteSession(agent: AgentId, runtime: Runtime, sessionId: string, limit = 20_000) {
  if ((await runtime.probe(agent)).state !== "ready") return false;
  let transport: Awaited<ReturnType<Runtime["connect"]>> | undefined;
  const tracked: Runtime = { ...runtime, connect: async (...args) => transport = await runtime.connect(...args) };
  const work = (async () => {
    const connection = await openConnection(agent, tracked, () => {}, () => {}, undefined, true);
    try {
      if (!connection.capabilities?.sessionCapabilities?.delete) return false;
      await connection.request("session/delete", { sessionId });
      return true;
    } finally { await connection.close(); }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The agent did not answer.")), limit); });
  try {
    return await Promise.race([work, late]);
  } catch (error) {
    // Stopping it also ends a request that would otherwise wait for good.
    work.catch(() => {});
    await transport?.stop().catch(() => {});
    throw error;
  } finally { clearTimeout(timer); }
}

export type Session = Awaited<ReturnType<typeof openSession>>;
