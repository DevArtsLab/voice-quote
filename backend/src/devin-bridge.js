// Minimal Devin ACP client: one subprocess, newline-delimited JSON-RPC on stdio.
import { spawn, execSync } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ACP_CONFIG_KEYS = ["model", "thought_level", "speed"];
const CHILD_ENV_ALLOW = new Set([
  "HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "DEVIN_ORG_ID",
  "DEVIN_SANDBOX",
]);

function modelPolicyPath() {
  return (
    process.env.DEVIN_MODEL_POLICY ?? join(homedir(), ".config/devin/model-policy.json")
  );
}

function modelPolicy() {
  try {
    return JSON.parse(readFileSync(modelPolicyPath(), "utf8"));
  } catch {
    return {};
  }
}

function childEnv() {
  const keep = new Set(
    (process.env.DEVIN_BRIDGE_ENV_ALLOW ?? "")
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
  );
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (CHILD_ENV_ALLOW.has(k) || keep.has(k)) env[k] = v;
  }
  return env;
}

export function devinBin() {
  try {
    return execSync("which devin", { encoding: "utf8" }).trim() || null;
  } catch {
    const local = join(homedir(), ".local/bin/devin");
    try {
      readFileSync(local);
      return local;
    } catch {
      return null;
    }
  }
}

export function devinAvailable() {
  return devinBin() !== null;
}

export class DevinBridge {
  constructor(cwd) {
    this.cwd = cwd;
    const alias = modelPolicy().alias;
    const command = [
      devinBin(),
      "acp",
      "--agent-type",
      "summarizer",
      ...(alias ? ["--model", alias] : []),
    ];
    this.proc = spawn(command[0], command.slice(1), {
      cwd,
      env: childEnv(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.sessionId = null;
    this._sessionPromise = null;
    this.model = null;
    this.alive = true;
    this._nextId = 1;
    this._pending = new Map();
    this._chunks = [];
    this._promptChain = Promise.resolve();
    const failPending = (error) => {
      this.alive = false;
      for (const { reject } of this._pending.values()) reject(error);
      this._pending.clear();
    };
    this.proc.on("error", failPending);
    this.proc.on("exit", () => failPending(new Error("devin acp process exited")));
    createInterface({ input: this.proc.stdout }).on("line", (line) =>
      this._onLine(line),
    );
    this._ready = this._rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "voice-quote", version: "1.0" },
    });
    this._ready.catch(() => {});
  }

  _send(obj) {
    this.proc.stdin.write(JSON.stringify(obj) + "\n");
  }

  _onLine(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if ("method" in msg && "id" in msg) return this._handleRequest(msg);
    if ("id" in msg) {
      const p = this._pending.get(msg.id);
      if (p) {
        this._pending.delete(msg.id);
        if ("error" in msg)
          p.reject(new Error(`${p.method}: ${msg.error.message ?? msg.error}`));
        else p.resolve(msg.result ?? {});
      }
      return;
    }
    if (msg.method === "session/update") {
      const update = msg.params?.update ?? {};
      if (update.sessionUpdate === "agent_message_chunk") {
        const text = update.content?.text;
        if (text) this._chunks.push(text);
      } else if (update.sessionUpdate === "config_option_update") {
        this._applyConfigOptions(update.configOptions ?? []);
      }
    }
  }

  _handleRequest(msg) {
    const { id, method, params = {} } = msg;
    if (method === "session/request_permission") {
      const options = params.options ?? [];
      const chosen = options.find((o) => String(o.kind ?? "").startsWith("reject"));
      this._send({
        jsonrpc: "2.0",
        id,
        result: {
          outcome: chosen
            ? { outcome: "selected", optionId: chosen.optionId }
            : { outcome: "cancelled" },
        },
      });
    } else {
      this._send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `${method} not supported` },
      });
    }
  }

  _rpc(method, params, timeoutMs = 120000) {
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`${method}: no response in ${timeoutMs}ms`));
      }, timeoutMs);
      this._pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this._send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async newSession(timeoutMs = 60000) {
    const result = await this._rpc(
      "session/new",
      { cwd: this.cwd, mcpServers: [] },
      timeoutMs,
    );
    this.sessionId = result.sessionId;
    this._applyConfigOptions(result.configOptions ?? []);
    await this._enforceSessionConfig();
    return result;
  }

  async _enforceSessionConfig() {
    const acp = modelPolicy().acp ?? {};
    for (const key of ACP_CONFIG_KEYS) {
      if (typeof acp[key] !== "string") continue;
      const result = await this._rpc(
        "session/set_config_option",
        { sessionId: this.sessionId, configId: key, value: acp[key] },
        30000,
      );
      this._applyConfigOptions(result.configOptions ?? []);
    }
  }

  _applyConfigOptions(options) {
    for (const opt of options) {
      if (opt.id !== "model") continue;
      const cur = opt.currentValue;
      this.model = (opt.options ?? []).find((o) => o.value === cur)?.name ?? cur;
    }
  }

  prompt(text, timeoutMs = 180000) {
    // One ACP turn at a time per bridge.
    this._promptChain = this._promptChain
      .catch(() => {})
      .then(() => this._promptTurn(text, timeoutMs));
    return this._promptChain;
  }

  async ensureSession() {
    if (!this.alive) throw new Error("devin acp process exited");
    if (!this._sessionPromise) {
      this._sessionPromise = (async () => {
        await this._ready;
        if (!this.sessionId) await this.newSession();
      })();
      this._sessionPromise.catch(() => {
        this._sessionPromise = null;
      });
    }
    await this._sessionPromise;
  }

  async _promptTurn(text, timeoutMs) {
    await this.ensureSession();
    this._chunks = [];
    const result = await this._rpc(
      "session/prompt",
      { sessionId: this.sessionId, prompt: [{ type: "text", text }] },
      timeoutMs,
    );
    return { reply: this._chunks.join("").trim(), usage: result.usage ?? null };
  }

  close() {
    try {
      this.proc.kill();
    } catch {}
  }
}
