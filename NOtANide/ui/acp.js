// acp.js — ACP (JSON-RPC 2.0 over NDJSON) client. Direct port of
// devinGUI/src/acp.ts semantics, adapted to live behind the C# bridge:
// each pane owns one `devin.exe acp` child; C# pumps raw lines.
"use strict";

let _creds = null;
async function credentials() {
  if (_creds !== null) return _creds;
  const r = await Bridge.request("credentials");
  _creds = { apiKey: r.apiKey || "", apiServerUrl: r.apiServerUrl || "" };
  return _creds;
}

class AcpConn {
  constructor(paneId, sess /*Session*/) {
    this.pane = paneId;
    this.sess = sess;
    this.id = 0;
    this.waiters = new Map();
    this.notifyHandlers = new Set();
    this.alive = false;
    this.ready = false;   // init() completed on the live process
  }

  spawn(args = [], host = null) {
    this.host = host || null;
    const msg = { kind: "acp.spawn", pane: this.pane, args };
    if (host?.target) msg.host = { target: host.target, bin: host.bin || "devin" };
    Bridge.send(msg); this.alive = true; this.ready = false;
  }
  kill()  { Bridge.send({ kind: "acp.kill",  pane: this.pane }); this.alive = false; this.ready = false; }
  markDead() { this.alive = false; this.ready = false; }

  sendFrame(o) { Bridge.send({ kind: "acp.send", pane: this.pane, line: JSON.stringify(o) }); }

  call(method, params = {}, timeoutMs = 60000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(method + " timed out"));
      }, timeoutMs);
      this.waiters.set(id, { resolve, reject, timer });
      this.sendFrame({ jsonrpc: "2.0", id, method, params });
    });
  }

  onNotify(h) { this.notifyHandlers.add(h); return () => this.notifyHandlers.delete(h); }

  // raw stdout line from the host
  handleLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { AcpConsole.log(this.pane, "bad", line); return; }
    if (m.id !== undefined && (m.result !== undefined || m.error !== undefined)) {
      const w = this.waiters.get(m.id);
      if (w) {
        this.waiters.delete(m.id);
        clearTimeout(w.timer);
        if (m.error) w.reject(new Error(m.error.message || JSON.stringify(m.error)));
        else w.resolve(m.result);
      }
      return;
    }
    if (m.id !== undefined && m.method) return this.serverRequest(m);
    if (m.method) {
      for (const h of this.notifyHandlers) {
        try { h(m.method, m.params); } catch (e) { console.error(e); }
      }
    }
  }

  // agent → client requests. Declared capabilities MUST have handlers —
  // an unanswered request hangs the agent mid-turn.
  async serverRequest(m) {
    const reply = (result) =>
      this.sendFrame({ jsonrpc: "2.0", id: m.id, result });
    const fail = (code, message) =>
      this.sendFrame({ jsonrpc: "2.0", id: m.id, error: { code, message } });
    try {
      switch (m.method) {
        case "session/request_permission":
          this.sess.onPermissionRequest(m);
          return;
        case "elicitation/create":
          this.sess.onElicitation(m, reply, fail);
          return;
        case "fs/read_text_file": {
          const p = m.params || {};
          const r = await Bridge.request("fs.read", { path: p.path });
          if (r.err) return fail(-32602, r.err);
          let text = r.text || "";
          // optional 1-based line window (ACP spec)
          if (p.line != null || p.limit != null) {
            const lines = text.split("\n");
            const start = Math.max(0, (p.line || 1) - 1);
            text = lines.slice(start, p.limit != null ? start + p.limit : undefined).join("\n");
          }
          return reply({ content: text });
        }
        case "fs/write_text_file": {
          const p = m.params || {};
          const r = await Bridge.request("fs.write", { path: p.path, content: p.content || "" });
          if (r.err) return fail(-32602, r.err);
          return reply({});
        }
        case "_cognition.ai/clipboard/write": {
          const p = m.params || {};
          const r = await Bridge.request("clipboard.write", { text: p.text || "" });
          return r.err ? fail(-32603, r.err) : reply({});
        }
        case "elicitation/complete":
          // arrives as a request in some builds — acknowledge, dismiss the card
          this.sess.onElicitationComplete?.(m.params || {});
          return reply({});
        default:
          AcpConsole.log(this.pane, "in", `UNHANDLED ${m.method} ${JSON.stringify(m.params || {}).slice(0, 300)}`);
          return fail(-32601, "unsupported");
      }
    } catch (e) {
      console.error(m.method, e);
      return fail(-32603, String(e && e.message || e));
    }
  }

  respondPermission(reqId, optionId, revisedCommand = null) {
    const outcome = { outcome: "selected", optionId };
    // IDE sends the user's command revision back inside the outcome — the
    // agent prefers it over a separate command/revise call
    if (revisedCommand != null)
      outcome._meta = { "cognition.ai/editableCommand": revisedCommand };
    this.sendFrame({ jsonrpc: "2.0", id: reqId,
      result: { outcome } });
  }

  notify(method, params) {
    this.sendFrame({ jsonrpc: "2.0", method, params });
  }

  // Capability contract mirrors Devin Desktop's local connector
  // (extensions/windsurf/dist/acp/AGENTS.md): fs:true for subprocess agents
  // (they delegate file ops to the client — we passthrough to disk), false
  // for remote agents (they run on their own machine and never issue fs/*).
  // Every _meta flag declared here MUST have a handler in serverRequest or
  // the session — an unimplemented flag is a broken promise mid-turn.
  // Exact key set lifted from the IDE's initialize (extension.js:
  // clientCapabilities._meta). Omitted on purpose: clientProvidedModels
  // (downgrades model metadata — we have no catalog to re-enrich),
  // requestDiagnostics/editorContext/lazyEditorFiles (no editor),
  // fastContext (teamConfig-gated), mcpAuthorizationRelay (Phase 3 relay).
  static CAP_META = {
    "cognition.ai/subagentSupport": true,
    "cognition.ai/subagentControl": true,
    "cognition.ai/multiRootWorkspace": true,
    "cognition.ai/partialContent": true,
    "cognition.ai/messageGrouping": true,
    "cognition.ai/wholeUserMessages": true,
    "cognition.ai/refTagsRaw": true,
    "cognition.ai/groupedSessionConfigOptions": true,
    "cognition.ai/windsurfConfigBridge": true,
    "cognition.ai/revert": true,
    "cognition.ai/loadStats": true,
    "cognition.ai/mcp": true,
    "cognition.ai/plugins": true,
    "cognition.ai/localTools": true,
    "cognition.ai/diagnosticsSessionExport": true,
    "cognition.ai/toolCallQuestions": true,
    "cognition.ai/questionAnswerRows": true,
    "cognition.ai/browserPreview": true,
    "cognition.ai/browserPreviewOpen": true,
    "cognition.ai/sessionSearch": true,
    "cognition.ai/clipboard": true,
    "terminal_output": true,
  };

  async init() {
    const local = !this.host?.target;
    const r = await this.call("initialize", {
      protocolVersion: 2,
      clientCapabilities: {
        fs: { readTextFile: local, writeTextFile: local },
        elicitation: { form: {} },
        terminal: false,
        _meta: { ...AcpConn.CAP_META },
      },
      clientInfo: { name: "notanide", title: "NOtANide", version: "1.0.0" },
    });
    this.caps = r?.agentCapabilities || {};
    const creds = await credentials();
    if (!creds.apiKey) throw new Error("no api_key in credentials.toml");
    // Same as the IDE: methodId "windsurf-api-key" + _meta api_key/api_server_url.
    // (methodId "devin-browser" + a `meta` field the server ignores = browser
    // PKCE flow + a dead callback tab per spawn.)
    await this.call("authenticate", {
      methodId: "windsurf-api-key",
      _meta: { api_key: creds.apiKey, api_server_url: creds.apiServerUrl },
    });
    this.ready = true;
    return r;
  }

  loadSession(sessionId, cwd, timeoutMs) {
    // cognition.ai/loadStats opt-in: client mints the loadId the
    // loadStarting/loadRead/loadStats notifications are correlated by
    const loadId = "ld" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    return this.call("session/load", { sessionId, cwd, mcpServers: [],
      _meta: { "cognition.ai/loadId": loadId } }, timeoutMs || 120000);
  }
  newSession(cwd, additionalDirs) {
    const p = { cwd, mcpServers: [] };
    if (additionalDirs && additionalDirs.length) p.additionalDirectories = additionalDirs;
    return this.call("session/new", p, 120000);
  }
  prompt(sessionId, blocks) {
    return this.call("session/prompt", { sessionId, prompt: blocks }, 30 * 60000);
  }
  // ACP: session/cancel is a notification — sending it as a request gets -32601.
  cancel(sessionId) {
    this.sendFrame({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    return Promise.resolve(null);
  }
  closeSession(sessionId, force = false) {
    return this.call("session/close", { sessionId, force }, 30000).catch(() => null);
  }
  deleteSession(sessionId) {
    return this.call("session/delete", { sessionId }, 30000);
  }

  setMode(sessionId, modeId) {
    return this.call("session/set_mode", { sessionId, modeId }, 30000);
  }
  setConfigOption(sessionId, configId, value) {
    return this.call("session/set_config_option", { sessionId, configId, value }, 30000);
  }
  listSessions() { return this.call("session/list", {}); }

  // Cognition extension — only valid for sessions LOADED in this acp
  // process (unloaded → "Session not found"). App.renameSession falls back
  // to a direct title write for everything else.
  renameSession(sessionId, title) {
    return this.call("_cognition.ai/session/rename", { sessionId, title }, 30000);
  }
}

// Raw-frame debug console (View → ACP console).
const AcpConsole = {
  lines: [],
  lv: { out: true, in: true, err: true, bad: true },
  visible() { return !$("#consoleDrawer").classList.contains("hidden"); },
  log(pane, dir, text) {
    this.lines.push({ pane, dir, text });
    if (this.lines.length > 4000) this.lines.splice(0, 1000);
    if (this.visible()) this.renderTail();
  },
  renderTail() {
    const pane = $("#cdPane").value;
    const q = ($("#cdQ")?.value || "").toLowerCase();
    const body = $("#cdBody");
    const tail = this.lines.filter(l =>
      (pane === "*" || l.pane === pane) &&
      this.lv?.[l.dir] !== false &&
      (!q || l.text.toLowerCase().includes(q) || l.pane.toLowerCase().includes(q))
    ).slice(-400);
    body.innerHTML = tail.map(l =>
      `<div class="${l.dir === "in" ? "in" : l.dir === "err" ? "err" : "out"}">` +
      `${esc(l.pane)} ${l.dir === "in" ? "◀" : l.dir === "err" ? "⚠" : "▶"} ${esc(l.text.slice(0, 2000))}</div>`
    ).join("");
    body.scrollTop = body.scrollHeight;
  },
  toggle(show) {
    $("#consoleDrawer").classList.toggle("hidden", !show);
    if (show) this.renderTail();
  },
};
