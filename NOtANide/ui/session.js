// session.js — one Session per pane: owns the AcpConn lifecycle and maps
// session/update traffic onto PaneView blocks.
"use strict";

// update kinds that render transcript blocks — suppressed during attach when
// a history limit is set (the DB tail renders those rows with timestamps)
const REPLAY_BLOCK_KINDS = new Set([
  "user_message_chunk", "agent_message_chunk", "agent_thought_chunk",
  "tool_call", "tool_call_update", "plan",
]);

class Session {
  constructor(paneId, rootEl) {
    this.pane = paneId;
    this.conn = new AcpConn(paneId, this);
    this.view = new PaneView(rootEl);
    this.view.sess = this;   // render hooks (subagent cancel etc.) reach the conn
    this.view.onEarlier = () => this.earlierClicked();
    // unread = agent content arrived while another pane held focus;
    // _seen suppresses the open/replay burst from counting as unread
    this.view.onBlock = b => {
      if (b.type === "user" || !this._seen || App.focused === this.pane) return;
      this.markUnread();
    };
    setTimeout(() => { this._seen = true; }, 1600);
    // lazy ⧉ on code fences — delegation avoids per-block wiring; the button
    // survives invalidates because it's re-added on the next hover
    this.view.stream.addEventListener("mouseover", e => {
      const pre = e.target.closest("pre");
      if (!pre || pre._cb) return;
      const b = el("button", "copybtn"); b.innerHTML = I("copy"); b.title = "Copy";
      b.onclick = ev => {
        ev.stopPropagation();
        navigator.clipboard.writeText((pre.querySelector("code") || pre).innerText)
          .then(() => toast("Copied"));
      };
      pre._cb = b; pre.appendChild(b);
    });
    // older rows exist in message_nodes only once this pane has anchored a
    // rowId (db.tail path); pure-replay panes have no anchor to page back from
    this.view.hasOlder = () => !!this._earliestRowId && !this._noMoreOld;
    this.composer = new Composer(this, rootEl);
    this.header = {
      ttl: $(".p-head .ttl", rootEl),
      dir: $(".p-head .dir", rootEl),
      lock: $(".p-head .lock", rootEl),
      take: $(".p-head .take", rootEl),
    };
    // header dir mirrors the composer dir chip: local → Explorer, remote →
    // explanatory toast (it's not a local path)
    if (this.header.dir) {
      this.header.dir.style.cursor = "pointer";
      this.header.dir.onclick = () => {
        if (!this.cwd) return;
        if (this.host) toast(`Remote dir on ${this.host.label || this.host.target} — not a local path`);
        else Bridge.send({ kind: "openPath", path: this.cwd });
      };
    }
    this.sessionId = null;
    this.cwd = "";
    this.title = "";
    this.mode = "";
    this.modes = [];
    this.configOptions = [];
    this.commands = [];
    this.running = false;
    this.runStart = 0;
    this.queued = [];
    this.history = [];          // sent prompts, newest first (↑ recall)
    this.pendingPerms = new Map(); // requestId -> card
    this.pendingElicits = new Map(); // requestId -> elicitation form card
    this.statusEl = null;
    this._statusTick = 0;
    this.conn.onNotify((m, p) => this.onNotify(m, p));
    this._workStart = 0;
    this.suppressText = null;  // echo dedupe: user chunks re-sent by agent
    this.echoBuf = "";
    this.agentType = "";
  }

  optionValue(id) {
    const o = (this.configOptions || []).find(o => o.id === id);
    return o?.currentValue || "";
  }

  applyModes(r) {
    if (r?.modes) {
      this.modes = r.modes.availableModes || [];
      this.mode = r.modes.currentModeId || this.mode;
    }
    if (r?.configOptions) this.configOptions = r.configOptions;
  }

  // ---------- lifecycle ----------

  async open({ sessionId = null, cwd = "", title = "", agentType = "", pendingMode = "", additionalDirs = null, host = null } = {}) {
    this.title = title;
    this.agentType = agentType;
    this._pendingMode = pendingMode;
    this.cwd = cwd;
    this.host = host && host.target ? host : null;   // {id,label,target,bin} — remote agent over SSH
    this.paintHeader();
    if (sessionId) Bridge.request("db.prompts", { sid: sessionId }, 15000)
      .then(r => { for (const t of r.prompts || []) if (!this.history.includes(t)) this.history.push(t); })
      .catch(() => { });
    this.status("attaching to agent…", true);
    this.view.skeleton(true);
    this.conn.spawn(this.agentType ? ["--agent-type", this.agentType] : [], this.host);
    try {
      await this.conn.init();
      if (sessionId) {
        this.status("loading transcript…", true);
        this.sessionId = sessionId; // set before load so takeover knows it
        const r = await this.loadAndRender(sessionId);
        this.applyModes(r);
      } else {
        const r = await this.conn.newSession(cwd, additionalDirs);
        this.sessionId = r.sessionId;
        this.applyModes(r);
      }
      this.attached = true;
      if (this._pendingMode) {
        const ids = (this.modes || []).map(m => m.id || m.modeId);
        if (ids.includes(this._pendingMode)) this.setMode(this._pendingMode);
        else toast("Mode '" + this._pendingMode + "' not offered by this agent", true);
        this._pendingMode = "";
      }
      this.status(this.running ? "working…" : "ready", !this.running);
      Sidebar.noteAttached(this.sessionId);
      this.loadGoal();
      Hints.show("chips", $(".chip.mode", this.composer.root), {
        title: "Per-session controls",
        text: `Mode, model and thinking live here — each session keeps its own. Enter sends; Ctrl+Enter steers a running turn; ${I('stop')} cancels.`,
        place: "up",
      });
    } catch (e) {
      const msg = String(e.message || e);
      if (/lock|in use|busy|another/i.test(msg)) {
        this.lockedElsewhere = true;
        this.paintHeader();
        this.status("locked — read-only (session open elsewhere)", false, true);
        this.showLockedBanner();
        // remote locked sessions have no rows in OUR db — tail would show nothing
        if (!this.host) this.startDbTail();
        // the acp child is dead weight while locked — db.tail needs no
        // agent; killing it frees ~95–150 MB per locked pane
        this.conn.kill();
      } else {
        this.status("attach failed: " + msg, false, true);
      }
    }
    this.view.skeleton(false);
    // replay leaves the last streamed block flagged live; next live chunk re-adds it
    if (!this.running) this.view.stream.querySelectorAll(".a-msg.live")
      .forEach(n => n.classList.remove("live"));
    this.composer.refresh();
  }

  showLockedBanner() {
    // lock state lives in the pane header: 🔒 pill + Take over button
    this.header?.take?.classList.add("show");
    this.paintHeader();
  }

  hideLockedBanner() { this.header?.take?.classList.remove("show"); }

  async takeOver() {
    if (!this.sessionId) return;
    this.status("taking over…", true);
    this.stopDbTail();
    // the conn was killed on lock — spawn a fresh child to negotiate
    if (!this.conn.alive) {
      this.status("respawning agent…", true);
      this.conn.spawn([], this.host);
      try { await this.conn.init(); }
      catch (e) {
        this.status("respawn failed: " + e.message, false, true);
        this.startDbTail();
        return;
      }
    }
    try {
      await this.conn.closeSession(this.sessionId, true);
    } catch (e) {
      // server refuses while a live process holds the OS lock — no steal path
      this.status("still held by the other process — close it there first", false, true);
      this.startDbTail();
      this.conn.kill();   // useless again while locked
      return;
    }
    const r = await this.loadAndRender(this.sessionId).catch(e => {
      this.status("takeover failed: " + e.message, false, true);
      this.startDbTail(); // still locked — keep the read-only view
      this.conn.kill();
      return Promise.reject(e);
    });
    this.applyModes(r);
    this.lockedElsewhere = false;
    this.attached = true;
    this.hideLockedBanner();
    this.paintHeader();
    this.status("ready", true);
    this.composer.refresh();
  }

  // Load a session and its transcript. With a history limit set, ACP's
  // timestamp-less replay is suppressed and history comes from message_nodes
  // (same data, real created_at) — then ACP carries only live updates.
  async loadAndRender(sessionId) {
    const h = App.historyHours || 0, cnt = App.historyCount || 0;
    this._suppressReplay = !!(h || cnt);
    // DB history doesn't need the ACP attach — fetch in parallel so the
    // newest slice is on screen while session/load is still negotiating
    const dbP = (h || cnt) ? this.loadDbHistory() : Promise.resolve();
    this.refreshSubs();
    try { return await this.conn.loadSession(sessionId, this.cwd); }
    finally {
      // keep suppressing a beat — replay stragglers can trail the response
      setTimeout(() => { this._suppressReplay = false; }, 1000);
      if (h || cnt) {
        await dbP;
        // sweep live chunks committed while load was in flight
        setTimeout(() => this.tailOnce(), 3000);
        setTimeout(() => this.tailOnce(), 8000);
      } else this._suppressReplay = false;
    }
  }

  async loadDbHistory() {
    const h = App.historyHours || 0, cnt = App.historyCount || 0;
    const r = await Bridge.request("db.tail", {
      sid: this.sessionId, after: 0, since: App.historySince(),
      limit: cnt || 1500 }).catch(() => null);
    if (r === null) return this.sysLine("history unavailable — db.tail failed");
    const rows = r.rows || [];
    if (!rows.length) {
      // anchor the earlier-pager to the newest row so "earlier" can still
      // walk back beyond the window edge (fetch is rowId-exclusive)
      const a = await Bridge.request("db.tail", {
        sid: this.sessionId, after: 0, since: 0, limit: 1 }).catch(() => null);
      if (a?.rows?.length) this._earliestRowId = a.rows[0].rowId + 1;
    }
    const lab = cnt ? `last ${cnt} messages` : `last ${h}h`;
    this.sysLine(rows.length ? `history limited to ${lab} — earlier messages hidden`
                             : `no messages in the ${lab}`);
    this.ingestTailRows(rows);
  }

  // Render the newest slice immediately, then materialize older history above
  // it in idle batches — the pane is usable within a second even on huge
  // sessions, and older blocks stay unmounted (no DOM) until "earlier" opens.
  ingestTailRows(rows) {
    const BOOT = 200, BATCH = 250;
    const fresh = rows.filter(r => r.rowId > (this._tailAfter || 0));
    if (!fresh.length) return;
    const lo = fresh[0].rowId;
    if (lo < (this._earliestRowId || Infinity)) this._earliestRowId = lo;
    const older = fresh.slice(0, -BOOT);
    for (const row of fresh.slice(-BOOT)) {
      if (row.rowId > (this._tailAfter || 0)) this._tailAfter = row.rowId;
      this.renderTailRow(row);
    }
    const step = () => {
      if (!older.length) return;
      const slice = older.splice(Math.max(0, older.length - BATCH));
      const made = [];
      for (const row of slice) this.renderTailRow(row, made);
      this.view.blocks.unshift(...made);
      this.view.showEarlier();
      if (older.length) setTimeout(step, 40);
      else this._capTranscript();
    };
    if (older.length) setTimeout(step, 60);
    this._capTranscript();
    this._scheduleRetention();
  }

  // The DB is the archive — JS should hold the working set, not hoard it.
  // Bound logical blocks + dedupe maps; older content is re-fetched from
  // message_nodes when "earlier" reaches the retained edge.
  _capTranscript() {
    const KEEP = 900, v = this.view;
    if (v.blocks.length > KEEP) {
      const drop = v.blocks.splice(0, v.blocks.length - KEEP);
      for (const b of drop) b.node?.remove();
      v.showEarlier();
    }
    for (const m of [this._tailByMsg, v.toolIdx])
      if (m && m.size > 4000) {
        let n = m.size - 3000;
        for (const k of m.keys()) { if (n-- <= 0) break; m.delete(k); }
      }
  }

  // ---------- "last N messages" retention ----------
  // The history selector isn't just a load-time filter — with mN set the
  // transcript is a rolling window. 30s after content lands (rows ingested
  // or a turn ends), everything before the newest N message-groups is
  // evicted from JS + DOM, then idleTrim gives the memory back. A
  // message-group starts at each user/agent block; tools, thoughts and
  // work blocks trailing it belong to that message. History stays
  // reachable — "earlier" re-fetches from message_nodes, which is the
  // archive; JS holds only the window.
  _scheduleRetention() {
    if (!App.historyCount) return;
    clearTimeout(this._retentionT);
    this._retentionT = setTimeout(() => this._enforceRetention(), 30000);
  }

  _enforceRetention() {
    const cnt = App.historyCount, v = this.view;
    if (!cnt || !v?.blocks) return;
    let anchors = 0, cut = -1;
    for (let i = v.blocks.length - 1; i >= 0; i--) {
      const t = v.blocks[i].type;
      if ((t === "user" || t === "agent") && ++anchors > cnt) { cut = i; break; }
    }
    if (cut < 0) return;
    const dropped = v.blocks.splice(0, cut + 1);
    const dead = new Set(dropped);
    for (const b of dropped) {
      b.node?.remove();
      if (b.data?.toolCall?.toolCallId) v.toolIdx.delete(b.data.toolCall.toolCallId);
    }
    if (this._tailByMsg)
      for (const [k, b] of this._tailByMsg) if (dead.has(b)) this._tailByMsg.delete(k);
    if (dead.has(v.workGroup)) v.workGroup = null;
    if (dead.has(v.planBlock)) v.planBlock = null;
    v.showEarlier();             // earlier still re-fetches from the DB
    Bridge.send({ kind: "idleTrim" });
  }

  // "earlier": expand retained blocks first; past that, re-query the DB —
  // bounded memory even on all-time sessions.
  async earlierClicked() {
    if (this.view.hiddenCount() > 0) { this.view.expandWindow(); return; }
    if (this._noMoreOld || !this.sessionId || this._fetchingOld || !this._earliestRowId) return;
    this._fetchingOld = true;
    this.view.earlier.textContent = "loading…";
    const r = await Bridge.request("db.tail", {
      sid: this.sessionId, before: this._earliestRowId,
      since: App.historySince(), limit: 300 }).catch(() => null);
    const rows = (r?.rows || []).filter(row => row.rowId < this._earliestRowId);
    if (!rows.length) this._noMoreOld = true;
    else {
      this._earliestRowId = Math.min(this._earliestRowId, rows[0].rowId);  // advance even if every row dedupes/skips
      const made = [];
      for (const row of rows) this.renderTailRow(row, made);
      if (made.length) {
        this.view.blocks.unshift(...made);
        // mount the fetched chunk directly at the top — the tail-window
        // model can't express "older above", so these bypass it until the
        // next rebuild
        const st = this.view.stream, anchor = this.view.earlier.nextSibling;
        const h0 = st.scrollHeight, y0 = st.scrollTop;
        for (const b of made) {
          const n = this.view.renderBlock(b);
          if (n) { b.node = n; st.insertBefore(n, anchor); }
        }
        st.scrollTop = y0 + (st.scrollHeight - h0);   // content stays put
      }
    }
    this._fetchingOld = false;
    this.view.showEarlier();
  }

  // one-shot tail sweep for attached panes — catches anything committed to
  // message_nodes during attach that isn't replayed by ACP again
  async tailOnce() {
    if (!this.sessionId) return;
    const r = await Bridge.request("db.tail", {
      sid: this.sessionId, after: this._tailAfter || 0,
      since: App.historySince() }).catch(() => null);
    this.ingestTailRows(r?.rows || []);
  }

  // ---------- locked-session read-only view (db.tail) ----------

  // The IDE holds the ACP lock, but sessions.db is WAL — we can still read
  // message_nodes live. Poll the tail and render replay blocks so the pane
  // shows what's happening *right now* inside the other app's session.
  startDbTail() {
    if (this._tailTimer || !this.sessionId) return;
    this._tailAfter = 0;
    this._tailTimer = setInterval(() => this.pollDbTail(), 2500);
    this.pollDbTail();
  }

  stopDbTail() {
    clearInterval(this._tailTimer);
    this._tailTimer = 0;
    clearTimeout(this._retentionT);
  }

  async pollDbTail() {
    if (!this.lockedElsewhere) return this.stopDbTail();
    try {
      const r = await Bridge.request("db.tail", {
        sid: this.sessionId, after: this._tailAfter || 0, since: App.historySince() });
      this.ingestTailRows(r.rows || []);
    } catch { /* transient — next tick */ }
  }

  // chat_message is an OpenAI-style message: {role, content, tool_calls[],
  // thinking:{thinking}}. Assistant rows are stored twice (later copy wins)
  // so dedupe/replace by message_id. Pass `collect` to gather blocks instead
  // of mounting (history backfill — blocks stay unmounted above the window).
  renderTailRow(row, collect) {
    const emit = b => { b.ts = row.created_at ? row.created_at * 1000 : Date.now();
      if (collect) collect.push(b); else this.view.add(b); return b; };
    let msg;
    try { msg = JSON.parse(row.chatMessage || "{}"); } catch { return; }
    const role = msg.role || "";
    const mid = msg.message_id || ("row" + row.rowId);
    const content = typeof msg.content === "string" ? msg.content
      : Array.isArray(msg.content) ? msg.content.map(c => c?.text || "").join("") : "";
    const think = msg.thinking?.thinking || "";

    if (role === "tool") {
      const b = this.view.toolIdx.get(msg.tool_call_id);
      if (b) {
        b.data.toolCall.status = "completed";
        b.data.toolCall.rawOutput = content;
        b.data.elapsedMs = Date.now() - (b.data.startedAt || Date.now());
        this.view.invalidate(b);
      }
      return;
    }

    const prev = this._tailByMsg || (this._tailByMsg = new Map());
    const kinds = { user: "user", assistant: "agent" };
    if (role === "assistant" || role === "user") {
      const key = mid + ":text";
      if (content) {
        if (prev.has(key)) {
          const b = prev.get(key);
          b.data.text = content;
          this.view.invalidate(b);
        } else {
          prev.set(key, emit(new Block(kinds[role], { text: content, images: [] })));
        }
      }
      const tkey = mid + ":think";
      if (think && !prev.has(tkey))
        prev.set(tkey, emit(new Block("thought", { text: think })));
      else if (think && prev.has(tkey)) {
        const b = prev.get(tkey); b.data.text = think; this.view.invalidate(b);
      }
      for (const tc of msg.tool_calls || []) {
        if (prev.has(mid + ":tc:" + tc.id)) continue;
        const kindMap = { exec: "execute", bash: "execute", edit: "edit", write: "edit",
          read: "read", search: "search", grep: "search", glob: "search", think: "think" };
        const b = new Block("tool", { startedAt: Date.now(), toolCall: {
          toolCallId: tc.id, title: `Ran ${tc.name || "tool"}`, kind: kindMap[tc.name] || "other",
          rawInput: tc.arguments ?? "", status: "in_progress" } });
        prev.set(mid + ":tc:" + tc.id, b);
        this.view.toolIdx.set(tc.id, b);
        emit(b);
      }
    }
  }

  restart() {
    Bridge.send({ kind: "acp.respawn", pane: this.pane });
    this.conn.waiters.forEach(w => { clearTimeout(w.timer); w.reject(new Error("respawn")); });
    this.conn.waiters.clear();
    const sid = this.sessionId;
    this.sessionId = null;
    this.open({ sessionId: sid, cwd: this.cwd, title: this.title });
  }

  onAgentExit(code) {
    this.running = false;
    this.view.root.classList.remove("running");
    App.updateAct();
    this.attached = false;
    // remote sessions auto-reconnect — an ssh drop shouldn't orphan the pane.
    // not while lockedElsewhere (we killed the conn on purpose), not during
    // restart() (sessionId is null'd before the intentional respawn), and
    // never twice — an in-flight chain owns the next spawn.
    if (this.host && this.sessionId && !this.lockedElsewhere && !this._reconnecting) {
      this.autoReconnect(code, 1); return;
    }
    this.status(`agent exited (${code})`, false, true);
    const b = this.view.add(new Block("sys", { text: `devin.exe exited (${code})` }));
    this.fillSys(b);
    const btn = el("button", "restart"); btn.innerHTML = I("restart") + " restart agent";
    btn.onclick = () => this.restart();
    b.node?.appendChild(btn);
  }

  // SSH drops kill the channel AND the remote agent riding it — whether the
  // session survives is up to the remote's sessions.db. Reconnect respawns
  // the agent and tries session/load; `session_not_found` is terminal (the
  // session died with the agent — Devin solves this with a detached
  // acp-host; our bare-ssh transport can't keep it). Transient errors
  // (timeout, unreachable) retry with backoff — an ssh re-dial takes a beat.
  async autoReconnect(code, attempt) {
    const MAX = 4, delay = Math.min(30000, 2000 * attempt * attempt);
    const who = this.host?.label || this.host?.target || "the host";
    this._reconnecting = true;
    const b = this.view.add(new Block("sys", { text:
      `agent exited (${code}) — reconnecting to ${who}…` }));
    this.fillSys(b);
    this.status(`reconnecting… ${attempt}/${MAX}`, true);
    await new Promise(r => setTimeout(r, attempt === 1 ? 1500 : delay));
    // bail only if the pane/session went away or already re-attached
    if (!this.sessionId || this.attached) { this._reconnecting = false; return; }
    try {
      if (!this.conn.alive) this.conn.spawn([], this.host);
      if (!this.conn.ready) await this.conn.init();
      // suppress replay — the transcript is already rendered; reload just
      // re-arms the session for live updates
      this._suppressReplay = true;
      const r = await this.conn.loadSession(this.sessionId, this.cwd, 240000);
      setTimeout(() => { this._suppressReplay = false; }, 1500);
      this.applyModes(r);
      this.attached = true;
      this._reconnecting = false;
      this.status("reconnected", true);
      this.sysLine(`reconnected to ${who} — session resumed`);
      this.loadGoal?.();
    } catch (e) {
      this._suppressReplay = false;
      const msg = String(e.message || e);
      // session died with the remote agent — retrying can't resurrect it
      if (/not found|session_not_found/i.test(msg)) {
        this._reconnecting = false;
        this.status("session lost — the remote agent died with it", false, true);
        const rb = this.view.add(new Block("sys", { text:
          `session lost on ${who} — the remote agent exits when its ssh channel drops` }));
        this.fillSys(rb);
        const nb = el("button", "restart"); nb.innerHTML = I("plus") + " new session here";
        nb.onclick = () => App.openPane({ cwd: this.cwd, host: this.host });
        rb.node?.appendChild(nb);
        return;
      }
      if (attempt < MAX) return this.autoReconnect(code, attempt + 1);
      this._reconnecting = false;
      this.status(`reconnect failed — ${msg}`, false, true);
      const rb = this.view.add(new Block("sys", { text: `reconnect failed — ${msg}` }));
      this.fillSys(rb);
      const btn = el("button", "restart"); btn.innerHTML = I("restart") + " retry";
      btn.onclick = () => this.autoReconnect("manual", 1);
      rb.node?.appendChild(btn);
    }
  }

  // ---------- sending ----------

  async send(text, images = [], files = []) {
    // client-side commands — never reach the agent
    const local = (text || "").trim();
    if (local === "/steps") { window.Steps?.open(this); return; }
    const blocks = [];
    for (const img of images) blocks.push({ type: "image", data: img.data, mimeType: img.mime });
    for (const f of files)
      blocks.push(f._text != null
        ? { type: "resource", name: f.name,
            resource: { uri: "file:///" + encodeURIComponent(f.name), mimeType: f._mime, text: f._text } }
        : {
          type: "resource_link",
          uri: "file:///" + f.path.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/"),
          name: f.name,
        });
    if (text || !blocks.length) blocks.push({ type: "text", text });
    this.view.add(new Block("user", { text, images: images.map(i => i.url), files: files.map(f => f.name) }));
    if (text) { this.history.unshift(text); if (this.history.length > 200) this.history.length = 200; }
    this.suppressText = text;   // if the agent echoes our prompt back, drop it
    this.echoBuf = "";
    if (!this.sessionId) return;
    this.running = true;
    this.runStart = Date.now();
    this.view.root.classList.add("running");
    this.status("working…", true);
    this.composer.refresh();
    App.updateAct();
    try {
      const r = await this.conn.prompt(this.sessionId, blocks);
      this.turnDone();
      if (r?.stopReason === "cancelled" || r?.stopReason === "canceled")
        this.sysLine("turn cancelled");
    } catch (e) {
      this.turnDone();
      if (/queue|busy|running/i.test(String(e))) {
        // mid-turn queue: the agent accepted it but errored visibly — keep as queued
        this.sysLine("message queued");
      } else this.sysLine("prompt failed: " + String(e.message || e));
    }
  }

  queueMessage(text, images = [], files = []) {
    if (!this.running) { this.send(text, images, files); return; }
    const block = this.view.add(new Block("queue", { text }));
    const entry = { text, images, files, block };
    // × on the chip — a queued message should be cancellable before it sends
    const x = el("button", "qc-x"); x.innerHTML = I("x");
    x.title = "Remove from queue";
    x.onclick = () => {
      const i = this.queued.indexOf(entry);
      if (i >= 0) this.queued.splice(i, 1);
      block.node?.remove();
      this.composer.refresh();
    };
    block.node?.appendChild(x);
    this.queued.push(entry);
    this.composer.refresh();
  }

  cancel() {
    if (this.sessionId) this.conn.cancel(this.sessionId);
  }

  markUnread() {
    if (this.unread) return;
    this.unread = true;
    this.view.root.classList.add("unread");
    Sidebar.refreshSoon();
  }

  clearUnread() {
    if (!this.unread) return;
    this.unread = false;
    this.view.root.classList.remove("unread");
    Sidebar.refreshSoon();
  }

  turnDone() {
    this.running = false;
    this.view.root.classList.remove("running");
    App.updateAct();
    // streaming carets belong to live turns only
    this.view.curAgent?.node?.classList.remove("live");
    this.view.stream.querySelectorAll(".a-msg.live").forEach(n => n.classList.remove("live"));
    this.status("ready", true);
    // completion pulse — "✓ done Ns" briefly replaces the ready label
    if (this.runStart) {
      const lab = $(".c-stat", this.composer.root)?.querySelector(".slab");
      if (lab) {
        lab.innerHTML = `<span class="ck">${I('check')}</span> done ${fmtDur(Date.now() - this.runStart)}`;
        clearTimeout(this._doneT);
        this._doneT = setTimeout(() => { if (!this.running) lab.textContent = "ready"; }, 2800);
      }
    }
    if (App.focused !== this.pane) App.flashDone?.(this.sessionId);
    this.finishWorkGroup();
    this._scheduleRetention();
    this.curUser = null;
    this.composer.refresh();
    const q = this.queued.splice(0);
    for (const m of q) { m.block?.node?.remove(); this.send(m.text, m.images, m.files); }
  }

  // Shift+Tab — cycle permission modes; Alt+T — cycle thinking level.
  cycleMode() {
    let ids = (this.modes || []).map(m => m.id || m.modeId).filter(Boolean);
    if (!ids.length) {
      const o = (this.configOptions || []).find(o => o.id === "mode");
      ids = (o?.options || []).map(x => x.value);
    }
    if (!ids.length) return;
    const cur = this.mode || this.optionValue("mode");
    const next = ids[(Math.max(0, ids.indexOf(cur)) + 1) % ids.length];
    this.setMode(next);
    toast("Mode → " + next);
  }

  cycleThink() {
    const o = (this.configOptions || []).find(o => o.id === "thought_level");
    const vals = (o?.options || []).map(x => x.value);
    if (!vals.length) return;
    const next = vals[(Math.max(0, vals.indexOf(o.currentValue)) + 1) % vals.length];
    this.setOption("thought_level", next);
    toast("Thinking → " + next);
  }

  // subagent count chip in the pane header (from Devin's subagent_heads)
  async refreshSubs() {
    if (!this.sessionId) return;
    try {
      const r = await Bridge.request("db.subagents", { sid: this.sessionId }, 8000);
      const n = (r.rows || []).length;
      const elc = this.view.root.querySelector(".p-head .subs");
      if (elc) {
        elc.style.display = n ? "" : "none";
        elc.innerHTML = n ? `${I('subagent')} ${n} sub${n > 1 ? "s" : ""}` : "";
        if (n) elc.title = (r.rows || []).map(x => x.agentId).join("\n");
      }
    } catch { }
  }

  async setMode(modeId) {
    if (!this.sessionId) return;
    try { await this.conn.setMode(this.sessionId, modeId); } catch (e) { toast("set_mode: " + e.message, true); }
  }
  async setOption(id, value) {
    if (!this.sessionId) return;
    try {
      const r = await this.conn.setConfigOption(this.sessionId, id, value);
      const opts = r?.configOptions;
      if (opts) this.configOptions = opts;
      this.composer.refresh();
    } catch (e) { toast("set " + id + ": " + e.message, true); }
  }

  // ---------- update dispatch ----------

  onNotify(method, params) {
    if (method === "session/update") return this.onUpdate(params);
    if (method === "_cognition.ai/output") return; // noisy; debug console has it
    if (method === "elicitation/complete") return this.onElicitationComplete(params);
    if (method === "_cognition.ai/browserPreview/opened") {
      // client owns preview browsing — open in the in-app BrowserWindow
      const url = params?.previewUrl || params?.url;
      if (url) Bridge.request("browser.open", { url }).catch(() => {});
      return;
    }
    if (method === "_cognition.ai/mcp/serversChanged") {
      window.McpAgentRefresh?.();
      return;
    }
    if (method === "_cognition.ai/revert/stepsUpdated" || method === "_cognition.ai/revert/resume") {
      window.Steps?.refresh();
      return;
    }
    if (method === "_cognition.ai/revert/historyRewound") {
      // the agent rewound — the visible transcript is now stale at the tail
      this.sysLine("history rewound by the agent");
      window.Steps?.refresh();
      this.tailOnce?.();
      return;
    }
    if (method === "_cognition.ai/agent_stopped") {
      const s = params?.stats || {};
      const bits = [];
      if (s.totalTimeMs) bits.push(`worked ${fmtDur(s.totalTimeMs)}`);
      if (s.toolCalls) bits.push(`${s.toolCalls} tool calls`);
      if (s.modelLabel) bits.push(s.modelLabel);
      if (bits.length) this.sysLine(bits.join(" · "));
      this.turnDone();
      return;
    }
    AcpConsole.log(this.pane, "in", method + " " + JSON.stringify(params).slice(0, 400));
  }

  onUpdate(params) {
    const u = params.update ?? params;
    if (params.sessionId && this.sessionId && params.sessionId !== this.sessionId) return;
    const meta = u._meta || params._meta || {};
    const evType = meta["cognition.ai/eventType"];
    const kind = u.sessionUpdate;
    AcpConsole.log(this.pane, "in", `session/update ${kind || ""} ${evType || ""}`);

    // history-limited attaches: replayed transcript blocks come from
    // message_nodes instead (timestamps); meta/state events still flow
    if (this._suppressReplay && REPLAY_BLOCK_KINDS.has(kind)) {
      if (evType) this.handleMetaEvent(evType, u, meta, true);
      return;
    }

    switch (kind) {
      case "user_message_chunk": {
        const t = contentText(u.content);
        if (!t) break;
        // echo dedupe: agent may replay our just-sent prompt back to us
        if (this.suppressText !== null) {
          this.echoBuf += t;
          if (this.echoBuf === this.suppressText) { this.suppressText = null; this.echoBuf = ""; break; }
          if (this.suppressText.startsWith(this.echoBuf)) break; // still matching
          // diverged — the buffer is real user text, flush it
          const flushed = this.echoBuf; this.suppressText = null; this.echoBuf = "";
          this.curUser = this.view.add(new Block("user", { text: flushed, images: [] }));
          break;
        }
        if (!this.curUser) this.curUser = this.view.add(new Block("user", { text: "", images: [] }));
        this.curUser.data.text += t;
        if (this.curUser.node) { this.curUser.node.textContent = this.curUser.data.text; this.view.scrollStick(); }
        break;
      }
      case "agent_message_chunk": {
        const t = contentText(u.content);
        if (!t) break;
        if (!this.view.curAgent) this.view.curAgent = this.view.add(new Block("agent", { text: "" }));
        this.view.curAgent.data.text += t;
        this.view.curAgent.node?.classList.add("live");
        this.view.invalidate(this.view.curAgent);
        break;
      }
      case "agent_thought_chunk": {
        const t = contentText(u.content);
        if (!t) break;
        if (!this.view.curThought) this.view.curThought = this.view.add(new Block("thought", { text: "" }));
        this.view.curThought.data.text += t;
        this.view.invalidate(this.view.curThought);
        break;
      }
      case "tool_call": {
        this.view.curAgent = null;
        this.view.curThought = null;
        const g = this.workGroup();
        const b = new Block("tool", { toolCall: u, startedAt: Date.now() });
        this.view.toolIdx.set(u.toolCallId, b);
        this.view.blocks.push(b);
        if (this.view.mounted(b)) {
          b.node = this.view.renderBlock(b);
          $(".wbody", g.node)?.appendChild(b.node);
          this.view.trimWindow();
          this.view.scrollStick();
        }
        break;
      }
      case "tool_call_update": {
        const b = this.view.toolIdx.get(u.toolCallId);
        if (!b) break;
        const tc = b.data.toolCall;
        for (const k of ["title", "kind", "status", "content", "locations", "rawInput", "rawOutput"])
          if (u[k] !== undefined) tc[k] = u[k];
        if (u._meta) tc._meta = { ...(tc._meta || {}), ...u._meta };
        if ((u.status === "completed" || u.status === "failed") && !b.data.elapsedMs)
          b.data.elapsedMs = Date.now() - b.data.startedAt;
        this.view.invalidate(b);
        this.updateWorkGroup();
        break;
      }
      case "plan": {
        if (!this.view.planBlock || this.view.planBlock.closed) {
          this.view.planBlock = this.view.add(new Block("plan", { entries: [] }));
        }
        this.view.planBlock.data.entries = u.entries || [];
        this.view.invalidate(this.view.planBlock);
        break;
      }
      case "available_commands_update":
        this.commands = u.availableCommands || [];
        break;
      case "current_mode_update":
        this.mode = u.currentModeId;
        this.composer.refresh();
        break;
      case "session_info_update":
        if (u.title) { this.title = u.title; this.paintHeader(); Sidebar.refreshSoon(); }
        break;
      case "usage_update":
        this.usagePct = u.used != null && u.size ? Math.round(100 * u.used / u.size) : null;
        this.usageUsed = u.used; this.usageSize = u.size;
        this.paintUsage();
        break;
      case "config_option_update":
        if (u.configOptions) this.configOptions = u.configOptions;
        this.composer.refresh();
        break;
      default:
        this.handleMetaEvent(evType, u, meta);
        break;
    }
    if (evType) this.handleMetaEvent(evType, u, meta, /*already*/ true);
  }

  handleMetaEvent(ev, u, meta, soft = false) {
    switch (ev) {
      case "initialized":
        if (u.title || meta.title) { this.title = u.title || meta.title; this.paintHeader(); Sidebar.refreshSoon(); }
        break;
      case "status_update": {
        const s = meta["cognition.ai/statusEnum"] || u.status;
        const msg = u.message || meta["cognition.ai/message"];
        if (s === "finished" || s === "completed") this.turnDone();
        if (msg) this.status(String(msg), true);
        break;
      }
      case "messages_in_queued": break; // composer shows our own queue
      case "terminal_update": {
        const pid = meta["cognition.ai/processId"];
        // attach output to matching tool block if we can find it
        for (const [, b] of this.view.toolIdx) {
          const tm = b.data.toolCall._meta || {};
          if (tm["cognition.ai/processId"] === pid) {
            b.data.toolCall.rawOutput = (b.data.toolCall.rawOutput || "") + (u.text || u.output || "");
            break;
          }
        }
        break;
      }
      case "archive": this.sysLine("session archived"); break;
      case "devin_suspended": this.sysLine("agent suspended"); this.turnDone(); break;
      case "devin_exited": this.sysLine("agent exited"); this.turnDone(); break;
      case "stop": this.turnDone(); break;
      default: if (!soft && ev) AcpConsole.log(this.pane, "in", "meta " + ev); break;
    }
  }

  // ---------- worklog grouping ----------

  workGroup() {
    if (this.view.workGroup && this.view.workGroup.node) return this.view.workGroup;
    const b = new Block("work", {});
    const g = el("details", "blk work");
    g.innerHTML = `<summary><span class="wtime">Working…</span><span class="wstat"></span><span class="wplus"></span></summary><div class="wbody"></div>`;
    b.node = g;
    this.view.blocks.push(b);
    this.view.stream.appendChild(g);
    this.view.trimWindow();
    this.view.workGroup = b;
    this._workStart = this._workStart || Date.now();
    this._workCount = this._workCount || 0;
    this.updateWorkGroup();
    this.view.scrollStick();
    return b;
  }

  updateWorkGroup() {
    const b = this.view.workGroup;
    if (!b || !b.node) return;
    this._workCount = (this._workCount || 0) + 1;
    const n = this._workCount;
    $(".wstat", b.node).textContent = `${n} action${n === 1 ? "" : "s"}`;
    $(".wplus", b.node).textContent = n ? `+${n}` : "";
  }

  finishWorkGroup() {
    const b = this.view.workGroup;
    if (b && b.node) {
      const ms = Date.now() - (this._workStart || Date.now());
      $(".wtime", b.node).textContent = `Worked for ${fmtDur(ms)}`;
    }
    this.view.workGroup = null;
    this._workStart = 0;
    this._workCount = 0;
  }

  // ---------- permission requests ----------

  onPermissionRequest(m) {
    const params = m.params || {};
    const tc = params.toolCall || {};
    // requests often carry only {toolCallId} — the title/kind/rawInput live in
    // the tool_call update we already rendered. Correlate or the card shows a
    // bare "tool call" (this is what hid exit_plan_mode's plan).
    const seen = this.view.toolIdx.get(tc.toolCallId)?.data?.toolCall || {};
    const title = tc.title || seen.title || tc.kind || seen.kind || "tool call";
    const rawInput = tc.rawInput ?? seen.rawInput;
    const isPlanExit = tc.kind === "switch_mode" || seen.kind === "switch_mode" ||
      (tc.toolCallId || "").startsWith("exit_plan_mode");
    const card = el("div", "perm" + (isPlanExit ? " plan" : ""));
    card.innerHTML = `<div class="pt">${I('warn')} ${esc(title)}</div>`;
    if (isPlanExit && rawInput?.plan) {
      // the plan is markdown — render it readable, not a JSON blob
      const pd = el("div", "pd plan-md");
      pd.innerHTML = Md.render(String(rawInput.plan).slice(0, 12000));
      card.appendChild(pd);
      // planFilePath → editable: Devin writes plans to a file the agent
      // re-reads on accept, so editing the file IS editing the plan
      const planPath = tc._meta?.["cognition.ai/planFilePath"] ??
        seen._meta?.["cognition.ai/planFilePath"];
      if (planPath && !this.host) {
        const eb = el("button", "pedit-plan"); eb.innerHTML = I("edit") + " Edit plan";
        eb.onclick = async () => {
          const r = await Bridge.request("fs.read", { path: planPath }, 15000).catch(() => null);
          if (r?.text == null) { toast("can't read plan file", true); return; }
          const ta = el("textarea", "pedit-inp plan-ta");
          ta.value = r.text;
          ta.rows = Math.min(24, Math.max(10, (r.text.match(/\n/g) || []).length + 2));
          const row = el("div", "pbtns");
          const save = el("button", "opt btn btn-pri"); save.innerHTML = `<span>Save plan</span>`;
          const cx = el("button", "opt btn btn-sec"); cx.innerHTML = `<span>Cancel</span>`;
          save.onclick = async () => {
            const w = await Bridge.request("fs.write", { path: planPath, text: ta.value }).catch(e => ({ err: String(e) }));
            if (w?.err) { toast("save: " + w.err, true); return; }
            pd.innerHTML = Md.render(ta.value.slice(0, 12000));
            pd.classList.remove("hidden"); row.remove(); ta.remove();
          };
          cx.onclick = () => { pd.classList.remove("hidden"); row.remove(); ta.remove(); };
          row.appendChild(save); row.appendChild(cx);
          pd.classList.add("hidden");
          pd.after(ta, row);
          ta.focus();
        };
        card.appendChild(eb);
      }
    } else if (rawInput != null) {
      const detail = typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput, null, 1);
      const pd = el("div", "pd");
      pd.textContent = String(detail).slice(0, 4000);
      card.appendChild(pd);
    }
    // editable command — the agent marks exec approvals it will accept a
    // revision for; edit first, then Allow runs the revised text
    const editable = tc._meta?.["cognition.ai/editableCommand"] ??
      seen._meta?.["cognition.ai/editableCommand"];
    let editInp = null;
    if (typeof editable === "string") {
      const wrap = el("div", "pedit");
      const lab = el("div", "pedit-lab", "command — edit before approving");
      editInp = el("textarea", "pedit-inp");
      editInp.value = editable;
      editInp.rows = Math.min(6, Math.max(2, (editable.match(/\n/g) || []).length + 1));
      editInp.spellcheck = false;
      wrap.appendChild(lab); wrap.appendChild(editInp);
      card.appendChild(wrap);
    }
    const btns = el("div", "pbtns");
    const order = { allow_once: 0, allow_always: 1, reject_once: 2, reject_always: 3 };
    const opts = [...(params.options || [])].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
    const role = { allow_once: "btn btn-pri", allow_always: "btn btn-sec",
      reject_once: "btn btn-danger", reject_always: "btn btn-danger" };
    const pick = oid => {
      card.remove(); kd.off();
      this.pendingPerms.delete(m.id); App.updateAct();
      if (!this.pendingPerms.size) this.view.root.classList.remove("hasperm");
      const revised = editInp && editInp.value.trim() !== editable.trim()
        ? editInp.value.trim() : null;
      if (revised) {
        // fire-and-forget — the agent logs a param error if the shape
        // drifts, and the permission response still lands either way
        this.conn.notify("_cognition.ai/command/revise",
          { sessionId: this.sessionId, toolCallId: tc.toolCallId || seen.toolCallId, command: revised });
      }
      this.conn.respondPermission(m.id, oid, revised);
    };
    const kd = ev => {
      if (!card.isConnected) { document.removeEventListener("keydown", kd); return; }
      const t = (ev.target.tagName || "").toLowerCase();
      if (t === "input" || t === "textarea" || ev.target.isContentEditable) return;
      const n = +ev.key;
      if (n >= 1 && n <= btns.children.length) { ev.preventDefault(); btns.children[n - 1].click(); }
    };
    kd.off = () => document.removeEventListener("keydown", kd);
    document.addEventListener("keydown", kd);
    opts.forEach((o, i) => {
      const b = el("button", "opt " + (role[o.kind] || "btn btn-sec"));
      b.innerHTML = `<span>${esc(o.name || o.optionId)}</span><kbd class="kh">${i + 1}</kbd>`;
      b.onclick = () => pick(o.optionId);
      btns.appendChild(b);
    });
    if (!opts.length) {
      const b = el("button", "opt btn btn-sec");
      b.innerHTML = `<span>Dismiss</span><kbd class="kh">1</kbd>`;
      b.onclick = () => pick("reject_once");
      btns.appendChild(b);
    }
    card.appendChild(btns);
    this.view.stream.appendChild(card);
    this.view.scrollStick();
    this.pendingPerms.set(m.id, card);
    this.view.root.classList.add("hasperm");
    if (App.focused !== this.pane) this.markUnread();
    App.updateAct();
  }

  // ---------- elicitation forms (typed cards — plan approvals etc.) ----------

  onElicitation(m, reply, fail) {
    try {
      const card = Elicit.card(this, m, reply);
      this.view.stream.appendChild(card);
      this.view.scrollStick();
      this.pendingElicits.set(m.id, card);
      this.view.root.classList.add("hasperm");
      if (App.focused !== this.pane) this.markUnread();
      App.updateAct();
    } catch (e) {
      console.error("elicitation", e);
      fail(-32603, String(e && e.message || e));
    }
  }

  onElicitationComplete(params) {
    Elicit.complete(this, params);
    if (!this.pendingElicits.size && !this.pendingPerms.size)
      this.view.root.classList.remove("hasperm");
  }

  // ---------- chrome ----------

  paintHeader() {
    if (this.header.ttl) this.header.ttl.textContent = this.title || baseName(this.cwd) || "New session";
    if (this.header.dir) {
      this.header.dir.textContent = this.cwd;
      this.header.dir.title = this.host
        ? `Remote path on ${this.host.label || this.host.target}`
        : "Open in Explorer";
    }
    if (this.header.lock) this.header.lock.style.display = this.lockedElsewhere ? "" : "none";
    const fico = this.view?.root?.querySelector(".p-head .fico");
    if (fico) {
      fico.innerHTML = this.host ? I("server") : I("folder");
      fico.title = this.host ? `Remote agent — ${this.host.label || this.host.target} (SSH)` : "";
    }
    this.paintGoal();
  }

  // goal chip — the agent keeps working toward it across turns (set via /goal)
  async loadGoal() {
    if (!this.sessionId || !this.conn?.alive) return;
    const r = await this.conn.call("_cognition.ai/goal/get", { sessionId: this.sessionId }, 8000)
      .catch(() => null);
    const g = r?.goal ?? r;
    this.goal = (g && (g.text || g.objective || g.description)) || null;
    this._goalDone = !!(g && (g.status === "done" || g.status === "completed"));
    this.paintGoal();
  }

  paintGoal() {
    const g = this.view?.root?.querySelector(".p-head .goal");
    if (!g) return;
    if (!this.goal) { g.style.display = "none"; return; }
    g.style.display = "";
    g.innerHTML = (this._goalDone ? I("boxCheck") : I("goal")) + " " + esc(String(this.goal).slice(0, 60));
    g.title = `Goal: ${this.goal}` + (this._goalDone ? " (done)" : "");
    g.onclick = e => {
      const items = [];
      if (!this._goalDone) items.push({ label: "Resume goal", icon: I("play"),
        onClick: () => this.conn.call("_cognition.ai/goal/resume", { sessionId: this.sessionId }).catch(() => {}) });
      items.push({ label: "Clear goal", icon: I("x"), danger: !this._goalDone,
        onClick: async () => {
          await this.conn.call("_cognition.ai/goal/clear", { sessionId: this.sessionId }).catch(() => {});
          this.goal = null; this.paintGoal();
        } });
      Popup.show(e.currentTarget, items);
    };
  }

  status(text, live = false, warn = false) {
    const s = $(".c-stat", this.composer.root);
    if (!s) return;
    this.view.statusEl = s;
    s.querySelector(".slab").textContent = text;
    s.classList.toggle("idle", !live);
    s.classList.toggle("run", this.running);
    s.classList.toggle("warn", !!warn);
    this.paintUsage();
    if (!live && this._statusTick) { clearInterval(this._statusTick); this._statusTick = 0; }
    if (live) {
      if (!this._statusTick) this._statusTick = setInterval(() => {
        if (this.running) {
          // runStart is only stamped when WE send the prompt — a session
          // already running at attach leaves it 0 → epoch-scale durations
          if (!this.runStart) this.runStart = Date.now();
          const lab = s.querySelector(".slab");
          if (lab) lab.textContent = `working… ${fmtDur(Date.now() - this.runStart)}`;
        }
      }, 1000);
    }
  }

  paintUsage() {
    const el = this.view.statusEl;
    if (!el) return;
    const arc = el.querySelector(".cring-arc"), lab = el.querySelector(".cpct");
    if (!arc || !lab) return;
    const pct = this.usagePct == null ? 0 : Math.min(100, this.usagePct);
    arc.style.strokeDashoffset = (62.83 * (1 - pct / 100)).toFixed(1);
    lab.textContent = this.usagePct == null ? "—" : pct + "%";
    el.classList.toggle("ctx-hot", this.usagePct > 65 && this.usagePct <= 85);
    el.classList.toggle("ctx-full", this.usagePct > 85);
  }

  sysLine(text) {
    const b = this.view.add(new Block("sys", { text }));
    this.fillSys(b);
  }
  fillSys(b) { if (b.node) b.node.textContent = b.data.text; }

  sysMessageEl() { }
}

function contentText(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (content.type === "text") return content.text || "";
  return "";
}
