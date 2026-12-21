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
  }

  spawn(args = []) { Bridge.send({ kind: "acp.spawn", pane: this.pane, args }); this.alive = true; }
  kill()  { Bridge.send({ kind: "acp.kill",  pane: this.pane }); this.alive = false; }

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

  // agent → client request. Only permission prompts get a real answer;
  // fs/terminal are refused at capability level so should never arrive.
  serverRequest(m) {
    if (m.method === "session/request_permission") {
      this.sess.onPermissionRequest(m);
      return;
    }
    this.sendFrame({ jsonrpc: "2.0", id: m.id,
      error: { code: -32601, message: "unsupported" } });
  }

  respondPermission(reqId, optionId) {
    this.sendFrame({ jsonrpc: "2.0", id: reqId,
      result: { outcome: { outcome: "selected", optionId } } });
  }

  async init() {
    const r = await this.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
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
    return r;
  }

  loadSession(sessionId, cwd) {
    return this.call("session/load", { sessionId, cwd, mcpServers: [] }, 120000);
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
  visible() { return !$("#consoleDrawer").classList.contains("hidden"); },
  log(pane, dir, text) {
    this.lines.push({ pane, dir, text });
    if (this.lines.length > 4000) this.lines.splice(0, 1000);
    if (this.visible()) this.renderTail();
  },
  renderTail() {
    const pane = $("#cdPane").value;
    const body = $("#cdBody");
    const tail = this.lines.filter(l => pane === "*" || l.pane === pane).slice(-400);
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
