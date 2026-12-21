// app.js — orchestrator: pane lifecycle, message dispatch, state restore,
// splitter layout, memory meter.
"use strict";

const App = {
  panes: {},          // paneId -> Session
  paneBySid: {},      // sessionId -> paneId (set once attached)
  _pendingSids: {},   // sessionId -> paneId (attach in flight — dedupe races)
  focused: null,
  paneSeq: 0,
};

const PANE_HTML = `
  <header class="p-head">
    <span class="fico">📁</span>
    <span class="ttl"></span>
    <span class="dir"></span>
    <span class="lock" style="display:none" title="Opened in another process — read-only live view. Take over reclaims it if that process has exited; otherwise close it there first.">🔒 locked elsewhere</span>
    <span class="subs" style="display:none" title="Subagents spawned under this session"></span>
    <span class="spacer"></span>
    <button class="take">Take over</button>
    <button class="pop" title="Focus">▢</button>
    <button class="x" title="Close panel">✕</button>
  </header>
  <div class="stream"></div>
  <footer class="composer">
    <div class="c-attachs"></div>
    <textarea class="c-input" rows="1"></textarea>
    <div class="c-bar">
      <button class="cb attach" title="Attach / mention">+</button>
      <button class="cb slash" title="Commands &amp; skills (/)">/</button>
      <span class="chip mode"><span></span><span class="lbl"></span></span>
      <span class="chip dir" title="Workspace — click to open in Explorer"></span>
      <span class="chip model" title="Model"><span class="lbl">Model</span><span class="caret">▾</span></span>
      <span class="chip think" title="Thinking / speed"><span class="lbl">🧠</span><span class="caret">▾</span></span>
      <span class="c-stat idle"><span class="pulse"></span><span class="slab"></span><span class="meter"><span class="bar"><span class="fill"></span></span><span class="mlab"></span></span></span>
      <button class="c-send" title="Send">⬆</button>
    </div>
  </footer>`;

App.boot = async function () {
  Menus.init();
  Sidebar.init();
  Bridge.onMessage(m => App.onHost(m));
  Bridge.send({ kind: "devinInfo" });
  setInterval(() => Bridge.send({ kind: "memory" }), 4000);
  $("#navBack").onclick = () => App.cyclePane(-1);
  $("#navFwd").onclick = () => App.cyclePane(1);
  $("#palette").onclick = () => App.openPalette();
  $("#act").onclick = () => {
    const ent = Object.entries(App.panes);
    const needy = ent.find(([, p]) => p.pendingPerms && p.pendingPerms.size) ||
      ent.find(([, p]) => p.running);
    if (needy) App.focusPane(needy[0]);
  };
  $("#mcpBtn").onclick = () => McpTools.open();
  $("#skillsBtn").onclick = () => SkillTools.open();
  $("#subsBtn").onclick = () => SubTools.open();
  $("#cdClose").onclick = () => AcpConsole.toggle(false);
  $("#cdClear").onclick = () => { AcpConsole.lines = []; AcpConsole.renderTail(); };
  $("#wMin").onclick = () => Bridge.send({ kind: "win.min" });
  $("#wMax").onclick = () => Bridge.send({ kind: "win.max" });
  $("#wCls").onclick = () => Bridge.send({ kind: "win.close" });
  $("#sbToggle").onclick = () => App.toggleSidebar();
  const brand = $(".sb-brand");
  brand.onclick = () => App.goHome();
  brand.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); App.goHome(); } };
  // first run — optional 5-step tour; the welcome hint is the fallback for
  // returning users who skipped it (one-shot either way)
  setTimeout(() => {
    if (!Hints.seen("tour")) App.startTour();
    else Hints.show("welcome", $("#newSessionBtn"), {
      title: "Welcome", place: "up",
      text: `Click a session to open it — the focused pane swaps to it.<br>
        <b>Enter</b> sends · <b>Ctrl+Enter</b> queues mid-turn · <b>Esc</b> stops.<br>
        Drag a session or pane tab to dock side-by-side.<br>
        <span style="color:var(--amber)">●</span> = live in the Devin IDE — opens read-only.<br>
        <b>Ctrl+/</b> shows every shortcut.`,
    });
  }, 1400);
  // caption fallback: if the runtime's NonClientRegionSupport didn't pick up
  // our app-region:drag areas, mousedown on bare topbar still reaches JS —
  // hand it to the native drag path. When NC support IS active the browser
  // consumes the hit and this never fires (no double-drag).
  const capTest = e => !e.target.closest("button,select,input,label,a,.tb-btn");
  const tb = $("#topbar");
  tb.addEventListener("mousedown", e => { if (e.button === 0 && capTest(e)) Bridge.send({ kind: "win.drag" }); });
  tb.addEventListener("dblclick", e => { if (capTest(e)) Bridge.send({ kind: "win.max" }); });

  const st = await Bridge.request("state.get").catch(() => null);
  let saved = {};
  try { saved = JSON.parse(st?.json || "{}"); } catch { saved = {}; }
  if (saved.sidebar === false) $("#sidebar").classList.add("hidden");
  if (saved.zoom && saved.zoom !== 1) { App._zoom = saved.zoom; document.body.style.zoom = saved.zoom; }
  App.linksExternal = !!saved.linksExternal;
  App.acuPrice = saved.acuPrice ?? 2.25;
  App.modelPrices = saved.modelPrices || {};   // {modelValue: {i,o,c}} user overrides
  App.filters = saved.filters || [];           // custom sidebar filters [{id,name,conds}]
  App.sbSpec = saved.sbSpec || null;           // active filter selection
  App.pins = new Set(saved.pins || []);
  App.colors = saved.colors || {};
  App.folders = saved.folders || {};     // {name: {collapsed}} — sidebar groups
  App.sbGroups = saved.sbGroups || {};   // {groupName: bool} — built-in group collapse state
  App.compactList = !!saved.compactList;
  App.applyCompact = () => $("#sidebar")?.classList.toggle("compact", App.compactList);
  App.applyCompact();
  App.animFx = saved.animFx !== false;   // ambient glass/motion layer (gear → Ambient FX)
  App.applyFx = () => document.body.classList.toggle("fx", App.animFx !== false);
  App.applyFx();
  App.folderOf = saved.folderOf || {};   // {sid: folderName}
  App.parents = saved.parents || {};     // {childSid: parentSid}
  Bridge.send({ kind: "linksExternal", value: App.linksExternal });
  // history selector: "6".."72" = hours window, "m6".."m50" = last N messages
  App.historySel = saved.historySel ??
    (saved.historyHours === undefined ? "6" : String(saved.historyHours));
  App.applyHistorySel = function () {
    const v = App.historySel;
    App.historyHours = v.startsWith("m") ? 0 : +v;
    App.historyCount = v.startsWith("m") ? +v.slice(1) : 0;
  };
  App.applyHistorySel();
  $("#historySel").value = App.historySel;
  $("#historySel").onchange = e => {
    App.historySel = e.target.value;
    App.applyHistorySel();
    // locked panes re-tail under the new window right away; attached panes
    // pick it up on their next open
    for (const s of Object.values(App.panes))
      if (s.lockedElsewhere) {
        s.stopDbTail();
        s._tailAfter = 0; s._tailByMsg = null;
        s.view.blocks.length = 0; s.view.rebuildAll();
        s.startDbTail();
      }
    toast(App.historyCount ? `History limited to last ${App.historyCount} messages — applies to newly opened sessions`
      : App.historyHours ? `History limited to last ${App.historyHours}h — applies to newly opened sessions`
        : "History limit off — full transcript on next open");
    App.saveSoon();
  };
  App.wireDnd();
  const panes = Array.isArray(saved.panes) ? saved.panes : [];
  const seenSids = new Set();
  const keyMap = {};
  for (const p of panes) {
    if (p.sessionId && seenSids.has(p.sessionId)) continue;  // dedupe restores
    if (p.sessionId) seenSids.add(p.sessionId);
    const s = App.openPane(p);
    if (s) { if (p.sessionId) keyMap[p.sessionId] = s.pane; else if (p.cwd) keyMap["cwd:" + p.cwd] = s.pane; }
  }
  if (saved.layout) Layout.restoreTree(saved.layout, keyMap);
  if (!panes.length) {
    App.showEmpty();
    setTimeout(() => Bridge.send({ kind: "idleTrim" }), 1500);
  }
  // belt-and-braces: if the page reloads, children are orphaned — C#
  // NavigationStarting already kills them; this covers any nav it misses.
  window.addEventListener("beforeunload", () => Bridge.send({ kind: "acp.killAll" }));

  // empty-state actions
  $("#ehNew").onclick = () => App.newSession();
  $("#ehPick").onclick = e => {
    const items = Sidebar.rows.slice(0, 200).map(r => ({
      label: r.title || baseName(r.dir) || r.id, desc: baseName(r.dir),
      onClick: () => App.openSession(r),
    }));
    if (items.length) Popup.showSearch(e.currentTarget, "Session", items);
    else App.newSession();
  };

  // collapse the sidebar to an icon rail only when truly cramped
  new ResizeObserver(([en]) => {
    const narrow = en.contentRect.width < 480;
    $("#sidebar").classList.toggle("rail", narrow);
    document.body.classList.toggle("narrow", narrow);
  }).observe($("#body"));
};

// History-depth cutoff (epoch seconds); 0 = load everything.
App.historySince = function () {
  return App.historyHours ? Math.floor(Date.now() / 1000) - App.historyHours * 3600 : 0;
};

// Home screen when no panes are open — fills the panes area with the real
// recent-session grid so the window never reads as an empty void.
App.showEmpty = function () {
  $("#emptyHint").classList.remove("hidden");
  App.renderEmpty();
};
// Logo → home: overlays the empty view on top of live panes (sessions stay
// attached — no teardown). Esc or picking a card dismisses it.
App.goHome = function () {
  const eh = $("#emptyHint");
  App.showEmpty();
  eh.classList.toggle("ovl", Object.keys(App.panes).length > 0);
};
App.hideEmpty = function () { const e = $("#emptyHint"); e.classList.add("hidden"); e.classList.remove("ovl"); };
// Per-session rollup for the home cards, fetched separately from db.sessions
// (heavier query — throttled to 45 s). Map: sid → {prompts,msgs,dayMsgs,tools,activeMin,acu}
App._sessStats = new Map();
App._sessStatsAt = 0;
App.loadSessStats = async function () {
  if (Date.now() - App._sessStatsAt < 45000) return;
  App._sessStatsAt = Date.now();
  const r = await Bridge.request("db.sessstats", {}, 60000).catch(() => null);
  if (!r || r.err || !Array.isArray(r.rows)) return;
  const m = new Map();
  for (const s of r.rows) m.set(s.id, s);
  App._sessStats = m;
  App.renderEmpty();   // patch cards in place once stats arrive
};

const fmtNum = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M"
  : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n));
// card icon tiles — stable hue from the title (or user's assigned color)
const tileHue = s => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 360; };
const tileBg = col =>
  typeof col === "string" && col.startsWith("#")
    ? (() => { const n = parseInt(col.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
        return `linear-gradient(135deg,rgb(${r},${g},${b}),rgb(${r * .5 | 0},${g * .5 | 0},${b * .5 | 0}))`; })()
    : `linear-gradient(135deg,hsl(${col} 42% 38%),hsl(${(col + 22) % 360} 42% 23%))`;
const fmtTime = ms => {
  const m = ms / 60000;
  if (m >= 600) return "≈" + (m / 60).toFixed(0) + "h";
  if (m >= 60) return "≈" + (m / 60).toFixed(1) + "h";
  if (m >= 1) return "≈" + Math.round(m) + "m";
  return "<1m";
};

App.renderEmpty = function () {
  if ($("#emptyHint").classList.contains("hidden")) return;
  App.loadSessStats();
  const grid = $("#ehGrid");
  const openSids = new Set(Object.values(App.panes).map(p => p.sessionId).filter(Boolean));
  const rows = Sidebar.rows.filter(r => !r.hidden).slice(0, 12);
  // diff-render: keep one element per session so the entrance animation
  // only plays for genuinely new cards — a full innerHTML rebuild made
  // every card re-animate on every poll tick (the visible jitter)
  const cards = (App._ehCards ||= new Map());
  const seen = new Set();
  rows.forEach((r, i) => {
    seen.add(r.id);
    const open = openSids.has(r.id);
    const status = r.locked && !open
        ? (r.lockPidAlive === false ? "stale lock — opens normally" : "in use — read only")
        : open ? "open" : ago(r.lastActivity);
    const title = r.title || baseName(r.dir) || r.id;
    const parId = (App.parents || {})[r.id];
    const parTitle = parId && (Sidebar.rows.find(x => x.id === parId)?.title || parId);
    const dir = (baseName(r.dir) || "") + (parTitle ? " · ↳ " + parTitle : "");
    const st = App._sessStats.get(r.id);
    const timeN = st && st.modelMs > 0 ? fmtTime(st.modelMs) : "";
    // $ cost priority: real billed credit > real billed ACU × $/ACU >
    // per-model token pricing (in/out/cache splits) > model-time estimate.
    const acuEff = st ? Math.max(st.acu || 0, (st.modelMs || 0) / 900000) : 0;
    const tokUsd = st ? Pricing.cost(r.model, st.tokIn, st.tokOut, st.tokCache) : 0;
    const isEst = st && !(st.acu > 0) && !(st.credit > 0);
    const estKind = st && st.acu > 0 ? "acu" : tokUsd > 0 ? "tok" : "ms";
    const usd = estKind === "acu" ? acuEff * (App.acuPrice || 2.25)
      : estKind === "tok" ? tokUsd : acuEff * (App.acuPrice || 2.25);
    const cost = st ? (st.credit > 0 ? "$" + st.credit.toFixed(2)
        : usd >= 0.01 ? "$" + (usd < 10 ? usd.toFixed(2) : usd.toFixed(0)) + (isEst ? " est" : "") : "") : "";
    const line = st ? [st.tokens > 0 ? fmtNum(st.tokens) + " tok" : "",
                       st.tools > 0 ? fmtNum(st.tools) + " tools" : "",
                       st.dayMsgs > 0 ? fmtNum(st.dayMsgs) + " msgs/24h" : ""]
                      .filter(Boolean).join(" · ") : "";
    const p = st ? Pricing.of(r.model) : null;
    const tip = st ? (estKind === "tok" && p
        ? `${fmtNum(st.tokIn)} in × $${p.i} + ${fmtNum(st.tokOut)} out × $${p.o} + ${fmtNum(st.tokCache)} cache × $${p.c} — ${Pricing.nameOf(r.model)} (${p.src === "list" ? "list" : p.src === "you" ? "your" : "est."} price)`
        : `${acuEff.toFixed(2)} ACU × $${(App.acuPrice || 2.25).toFixed(2)}/ACU` +
          (isEst ? " — estimated from model time (no billed ACU recorded)" : "")) : "";
    let c = cards.get(r.id);
    if (!c) {
      c = el("button", "eh-card");
      c.style.setProperty("--d", Math.min(i * 0.035, 0.35) + "s");
      c.innerHTML =
        `<div class="ec-t"><div class="ec-l"><span class="ec-tt"></span><div class="ec-d"></div></div>` +
        `<div class="ec-r"><span class="ec-time"></span><span class="ec-cost"></span></div></div>` +
        `<div class="ec-line"></div>` +
        `<div class="ec-s"></div><span class="ec-go">›</span>`;
      c.onclick = () => App.openSession(r);
      c.oncontextmenu = e => { e.preventDefault(); Sidebar.ctx(e, r); };
      c._sig = "";
      cards.set(r.id, c);
    }
    const tileCol = (App.colors || {})[r.id] || tileHue(r.title || r.id);
    const pillCls = status === "open" ? "open" : status.startsWith("in use") ? "inuse"
      : status.startsWith("stale") ? "stale" : "";
    const sig = status + "|" + title + "|" + dir + "|" + timeN + "|" + line + "|" + cost + "|" + open;
    if (c._sig !== sig) {
      const mounted = !!c.parentNode;
      c._sig = sig;
      c.classList.toggle("open", open);
      c.querySelector(".ec-tt").textContent = title;
      c.querySelector(".ec-d").textContent = dir;
      const tm = c.querySelector(".ec-time");
      tm.innerHTML = timeN ? `<b>${timeN}</b><i>agent time</i>` : "";
      tm.style.display = timeN ? "" : "none";
      const co = c.querySelector(".ec-cost");
      co.innerHTML = cost ? `<b>${esc(cost)}</b><i>est cost</i>` : "";
      co.title = tip;
      co.style.display = cost ? "" : "none";
      const ln = c.querySelector(".ec-line");
      ln.textContent = line;
      ln.style.display = line ? "" : "none";
      const s = c.querySelector(".ec-s");
      if (mounted && s.textContent !== status) {
        s.classList.remove("ec-pulse");
        void s.offsetWidth;
        s.classList.add("ec-pulse");
      }
      if (pillCls) s.innerHTML = `<span class="ec-pill ${pillCls}">${esc(status)}</span>`;
      else s.textContent = status;
    }
    if (grid.children[i] !== c) grid.insertBefore(c, grid.children[i] || null);
  });
  for (const [id, c] of cards) if (!seen.has(id)) { c.remove(); cards.delete(id); }
  $("#ehGrid").style.display = rows.length ? "" : "none";
  $(".eh-sec").style.display = rows.length ? "" : "none";
};

App.onHost = function (m) {
  switch (m.kind) {
    case "frame": {
      const s = App.panes[m.pane];
      if (s) { AcpConsole.log(m.pane, "in", m.line.slice(0, 1200)); s.conn.handleLine(m.line); }
      break;
    }
    case "stderr": AcpConsole.log(m.pane, "err", m.line.slice(0, 1200)); break;
    case "agentExit": {
      const s = App.panes[m.pane];
      if (s) s.onAgentExit(m.code);
      break;
    }
    case "memory": {
      const total = (m.workingSet || 0) + (m.webviewSet || 0) + (m.agentSet || 0);
      App._lastMem = m;
      const mb = total / 1048576;
      $("#mem .mt").textContent = `mem ${mb.toFixed(0)} MB`;
      $("#mem").title = `native ${(m.workingSet / 1048576).toFixed(0)} (managed ${((m.gcHeap || 0) / 1048576).toFixed(0)}) · webview ${((m.webviewSet || 0) / 1048576).toFixed(0)} · agents ${((m.agentSet || 0) / 1048576).toFixed(0)} MB — ${(mb / 4096 * 100).toFixed(0)}% of the old 4 GB ceiling — click for the breakdown`;
      if (!App._memWired) { App._memWired = 1; $("#mem").classList.add("tb-btn"); $("#mem").onclick = () => MemTools.openBreakdown(); }
      App.updateAct();
      if (m.sysTotal) {
        const usedGb = (m.sysTotal - m.sysAvail) / 1073741824, totGb = m.sysTotal / 1073741824;
        const cpu = m.cpuPct < 0 ? "—" : m.cpuPct + "%";
        $("#ram .rt").textContent = `ram ${usedGb.toFixed(1)}/${totGb.toFixed(0)} GB`;
        $("#ram .mfill").style.width = Math.min(100, Math.max(0, m.memLoad || 0)) + "%";
        $("#ram").title = `system RAM ${usedGb.toFixed(1)} of ${totGb.toFixed(1)} GB in use (${m.memLoad}%) — click for process trees sorted by RAM`;
        if (!App._ramWired) { App._ramWired = 1; $("#ram").classList.add("tb-btn"); $("#ram").onclick = () => MemTools.open("mem"); }
        $("#cpu .ct").textContent = `cpu ${cpu}`;
        $("#cpu").title = `total CPU ${cpu} — click for process trees sorted by CPU`;
        if (m.cpuPct >= 0) {
          (App._cpuHist = App._cpuHist || []).push(m.cpuPct);
          if (App._cpuHist.length > 48) App._cpuHist.shift();
          App.drawSpark();
        }
        if (!App._cpuWired) { App._cpuWired = 1; $("#cpu").classList.add("tb-btn"); $("#cpu").onclick = () => MemTools.open("cpu"); }
      }
      if (m.dbBytes > 0) {
        const gb = m.dbBytes / 1073741824;
        $("#dbsz").textContent = "db " + (gb >= 1 ? gb.toFixed(1) + " GB" : (m.dbBytes / 1048576).toFixed(0) + " MB");
        $("#dbsz").title = "sessions.db — Devin's transcript store (" + (m.dbBytes / 1048576).toFixed(1) + " MB) — click for database tools";
        if (!App._dbWired) { App._dbWired = 1; $("#dbsz").classList.add("tb-btn"); $("#dbsz").onclick = () => DbTools.open(); }
      }
      Hints.show("mem", $("#mem"), {
        title: "Honest memory",
        text: "native + webview + agent processes — the real total, not one V8 heap. Click it for the breakdown; the cpu chip shows every process tree.",
        place: "down",
      });
      break;
    }
    case "devinInfo": {
      const v = ((m.version || "").split("\n")[0].match(/[\d]+(?:\.[\d]+)+/) || [""])[0];
      App.devinVer = "devin " + (v || (m.version || "").split("\n")[0].slice(0, 24));
      App.devinExe = m.exe || "";
      break;
    }
    case "winState": {
      const b = $("#wMax");
      if (b) { b.classList.toggle("maxed", !!m.maximized); b.title = m.maximized ? "Restore" : "Maximize"; }
      break;
    }
    case "folder": {
      if (App._pendingFolder) { const cb = App._pendingFolder; App._pendingFolder = null; cb(m.path); }
      break;
    }
  }
};

// ---------- topbar extras: activity chip, cpu sparkline, palette ----------

App.drawSpark = function () {
  const cv = $("#cpuSpark"); if (!cv) return;
  const ctx = cv.getContext("2d"), w = cv.width, h = cv.height;
  const hst = App._cpuHist || [];
  ctx.clearRect(0, 0, w, h);
  if (hst.length < 2) return;
  ctx.beginPath();
  hst.forEach((v, i) => {
    const x = i / (48 - 1) * w, y = h - Math.min(100, v) / 100 * h;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  });
  ctx.strokeStyle = "rgba(110,168,255,.85)"; ctx.lineWidth = 1; ctx.stroke();
  ctx.lineTo((hst.length - 1) / 47 * w, h); ctx.lineTo(0, h); ctx.closePath();
  ctx.fillStyle = "rgba(110,168,255,.14)"; ctx.fill();
};

// ● N working / ⚠ N pending — click jumps to the neediest pane.
App.updateAct = function () {
  const el = $("#act"); if (!el) return;
  const panes = Object.values(App.panes);
  const run = panes.filter(p => p.running).length;
  const perm = panes.reduce((n, p) => n + (p.pendingPerms ? p.pendingPerms.size : 0), 0);
  if (!run && !perm) { el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  el.innerHTML = (perm ? `<span class="aperm">⚠ ${perm}</span>` : "") +
    (run ? `<span class="arun"><i>●</i>${run}</span>` : "");
};

// green flash on the sidebar row + home card when an unfocused session ends
App.flashDone = function (sid) {
  if (!sid) return;
  for (const n of [App._ehCards?.get(sid),
    document.querySelector(`.sb-item[data-sid="${CSS.escape(sid)}"]`)]) {
    if (!n) continue;
    n.classList.remove("done"); void n.offsetWidth; n.classList.add("done");
    setTimeout(() => n.classList.remove("done"), 2400);
  }
};

// first-run guided tour — Hints.tour owns one-shot persistence + navigation
App.startTour = function () {
  Hints.tour("tour", [
    { sel: "#newSessionBtn", title: "Start a session",
      text: "New sessions begin here — <b>Ctrl+N</b> works from anywhere." },
    { sel: "#sbList", title: "Sessions live here",
      text: "Click to open · drag onto a pane to dock side-by-side.<br><span style='color:var(--amber)'>●</span> = live in the Devin IDE — opens read-only." },
    { sel: "#palette", title: "Command palette",
      text: "<b>Ctrl+K</b> — every command, searchable. <b>?</b> shows all shortcuts." },
    { sel: "#mem", title: "Live vitals",
      text: "Heap, handles and CPU while agents work — the reason this shell exists." },
    { sel: "#act", title: "Activity",
      text: "Running turns and pending permission requests badge here." },
    { sel: "#agentsBtn", title: "Agents",
      text: "Devin, Review, Plan and Ask presets — pick the right brain for the job." },
  ]);
};

App.openPalette = function () {
  const items = [];
  for (const [pid, p] of Object.entries(App.panes)) {
    items.push({
      label: `${p.title || "New session"}  —  ${p.cwd || ""}`,
      desc: "pane · " + (p.sessionId || ""),
      onClick: () => App.focusPane(pid),
    });
  }
  for (const r of Sidebar.rows || []) {
    if (App.panes[r.paneId]) continue;
    items.push({
      label: `${r.title || "(untitled)"}  —  ${r.dir || r.workingDirectory || ""}`,
      desc: (r.locked ? "in use · " : "") + (r.id || r.sessionId || ""),
      onClick: () => App.openSession(r),
    });
  }
  const cmds = [
    ["New session", "Ctrl+N", () => App.newSession()],
    ["Close pane", "Ctrl+W", () => App.closeFocused()],
    ["Toggle sidebar", "Ctrl+B", () => App.toggleSidebar()],
    ["MCP servers", "Ctrl+M", () => McpTools.open()],
    ["Skills", "", () => SkillTools.open()],
    ["Subagent profiles", "", () => SubTools.open()],
    ["Database tools", "Ctrl+Shift+D", () => DbTools.open()],
    ["Process inspector", "", () => MemTools.open()],
    ["Memory breakdown", "", () => MemTools.openBreakdown()],
    ["ACP console", "Ctrl+`", () => App.toggleConsole()],
    ["Keyboard shortcuts", "Ctrl+/", () => Shortcuts.open()],
    ["Refresh sessions", "", () => Sidebar.refresh()],
    ["Reset zoom", "", () => App.zoom(0)],
    ["Reload UI", "", () => location.reload()],
  ];
  for (const [label, desc, fn] of cmds)
    items.push({ label: "› " + label, desc, onClick: fn });
  Popup.showSearch($("#palette"), "sessions & commands", items);
};

// ---------- panes ----------

// shared pane chrome: close/focus/takeover + header drag-to-dock. Re-bound
// after innerHTML swaps (swapPane) — the section-level mousedown survives
// innerHTML rewrites so it's only added once.
App._wireChrome = function (paneId, sec, sess) {
  $(".x", sec).onclick = () => App.closePane(paneId);
  $(".pop", sec).onclick = () => App.focusPane(paneId);
  $(".take", sec).onclick = () => sess.takeOver();
  if (!sec._wiredFocus) {
    sec._wiredFocus = true;
    sec.addEventListener("mousedown", () => App.focusPane(paneId), true);
  }
  const head = $(".p-head", sec);
  head.draggable = true;
  head.title = "Drag onto another pane's edge to move · edge = split";
  head.addEventListener("dragstart", e => {
    if (e.target.closest("button")) { e.preventDefault(); return; }
    App._d0 = { x: e.clientX, y: e.clientY };
    e.dataTransfer.setData("application/x-ds-pane", paneId);
    e.dataTransfer.effectAllowed = "move";
    document.body.classList.add("ds-drag");
  });
  head.addEventListener("dragend", () => document.body.classList.remove("ds-drag"));
};

App.openPane = function (info, drop) {
  // info: {sessionId?, cwd, title?}; drop: {target:paneId, zone:'l|r|t|b|c'}
  if (info.sessionId && !info.forcePane && (App.paneBySid[info.sessionId] || App._pendingSids[info.sessionId])) {
    const s = App.panes[App.paneBySid[info.sessionId] || App._pendingSids[info.sessionId]];
    App.focusPane(s.pane);
    return s;
  }
  const paneId = "p" + (++App.paneSeq);
  if (info.sessionId) App._pendingSids[info.sessionId] = paneId;
  App.hideEmpty();
  const sec = el("section", "pane mount");
  sec.id = paneId;
  sec.innerHTML = PANE_HTML;
  Layout.mount(paneId, sec, drop);

  const sess = new Session(paneId, sec);
  App.panes[paneId] = sess;
  App._wireChrome(paneId, sec, sess);

  sess.open(info).then(() => {
    if (sess.sessionId) {
      App.paneBySid[sess.sessionId] = paneId;
      if (info.parentOf) {
        (App.parents ||= {})[sess.sessionId] = info.parentOf;
        App.annotate(sess.sessionId, { parent: "devin-acp/devin-cli/" + info.parentOf });
      }
      if (info.folder) {
        (App.folderOf ||= {})[sess.sessionId] = info.folder;
        App.annotate(sess.sessionId, { folder: info.folder });
      }
      App.saveSoon(); Sidebar.refreshSoon();
    }
    delete App._pendingSids[info.sessionId];
  }).catch(() => delete App._pendingSids[info.sessionId]);
  App.focusPane(paneId);
  App.saveSoon();
  return sess;
};

// Click = navigate the focused pane to that session (NOT a new tile).
// Detaches the pane's current session exactly like closePane, then opens
// the new one in the same layout slot. Mid-turn panes are never silently
// killed — if the focused pane is working we open a new pane and say so.
App.swapPane = function (paneId, info) {
  const old = App.panes[paneId];
  if (!old) return App.openPane(info);
  const sec = document.getElementById(paneId);
  old.stopDbTail?.();
  if (old.sessionId) delete App.paneBySid[old.sessionId];
  delete App.panes[paneId];
  if (old.attached && old.conn?.alive) {
    const p = old.conn.closeSession(old.sessionId);
    Promise.race([p, new Promise(r => setTimeout(r, 2000))]).finally(() => old.conn.kill());
  } else old.conn?.kill();
  if (info.sessionId) App._pendingSids[info.sessionId] = paneId;
  sec.classList.remove("mount"); void sec.offsetWidth;  // restart mount anim on swap
  sec.classList.add("mount");
  sec.innerHTML = PANE_HTML;
  sec._dz = null;              // drop-zone overlay was inside the old innerHTML
  const sess = new Session(paneId, sec);
  App.panes[paneId] = sess;
  App._wireChrome(paneId, sec, sess);
  sess.open(info).then(() => {
    if (sess.sessionId) { App.paneBySid[sess.sessionId] = paneId; App.saveSoon(); Sidebar.refreshSoon(); }
    delete App._pendingSids[info.sessionId];
  }).catch(() => delete App._pendingSids[info.sessionId]);
  App.focusPane(paneId);
  App.saveSoon();
  Sidebar.refreshSoon();
  return sess;
};

App.openSession = function (row) {
  App.hideEmpty();   // dismiss the home overlay for any path (incl. focus-existing)
  const existing = App.paneBySid[row.id] || App._pendingSids[row.id];
  if (existing && App.panes[existing]) { App.focusPane(existing); return; }
  const ids = Object.keys(App.panes);
  if (!ids.length) return App.openPane({ sessionId: row.id, cwd: row.dir, title: row.title });
  const target = App.focused && App.panes[App.focused] ? App.focused : ids[0];
  if (App.panes[target].running) {
    toast(`"${App.panes[target].title || "Focused pane"}" is mid-turn — opened in a new pane instead`);
    return App.openPane({ sessionId: row.id, cwd: row.dir, title: row.title });
  }
  return App.swapPane(target, { sessionId: row.id, cwd: row.dir, title: row.title });
};

App.newSession = async function (agentType, pendingMode, opts) {
  App._pendingFolder = async path => {
    App.openPane({ cwd: path, agentType, pendingMode, folder: opts?.folder, parentOf: opts?.parentOf });
  };
  Bridge.send({ kind: "pickFolder" });
};

App.closePane = function (paneId) {
  const s = App.panes[paneId];
  if (!s) return;
  s.stopDbTail?.();
  // Kill first — the child is what holds memory. For an attached session,
  // give session/close a short window to settle gracefully, then kill.
  // (Sequencing kill behind closeSession once delayed it ~30 s behind a
  // saturated event loop — the orphan that prompted this rewrite.)
  if (s.attached && s.conn?.alive) {
    const p = s.conn.closeSession(s.sessionId);
    Promise.race([p, new Promise(r => setTimeout(r, 2000))]).finally(() => s.conn.kill());
  } else s.conn?.kill();
  const sec = document.getElementById(paneId);
  sec?.remove();
  Layout.unmount(paneId);
  if (s.sessionId) delete App.paneBySid[s.sessionId];
  delete App.panes[paneId];
  if (!Object.keys(App.panes).length) {
    App.showEmpty();
    Bridge.send({ kind: "idleTrim" });   // reclaim transcript/db-tail garbage now
  }
  App.saveSoon();
  Sidebar.refreshSoon();
};

App.closeFocused = function () { if (App.focused) App.closePane(App.focused); };

App.focusPane = function (paneId) {
  App.focused = paneId;
  $$(".pane").forEach(p => { p.style.outline = ""; p.classList.remove("focus"); });
  const sec = document.getElementById(paneId);
  if (sec) { sec.style.outline = "1px solid rgba(91,141,217,.25)"; sec.classList.add("focus"); }
};

App.cyclePane = function (dir) {
  const ids = Layout.leaves().filter(p => App.panes[p]);
  if (!ids.length) return;
  const i = Math.max(0, ids.indexOf(App.focused));
  const next = ids[(i + dir + ids.length) % ids.length];
  App.focusPane(next);
  $(".c-input", document.getElementById(next))?.focus();
};

// Drop a sidebar session onto a pane edge (split), center (append column),
// or empty space. Already open → move its pane instead of duplicating.
App.dropSession = function (row, targetPane, zone) {
  const existing = App.paneBySid[row.id] || App._pendingSids[row.id];
  if (existing) {
    if (existing === targetPane) { App.focusPane(existing); return; }
    Layout.move(existing, targetPane, zone || "c");
    App.focusPane(existing);
    App.saveSoon();
    Sidebar.refreshSoon();
    return;
  }
  App.openPane({ sessionId: row.id, cwd: row.dir, title: row.title },
               targetPane ? { target: targetPane, zone } : null);
};

// Drag-over feedback + drop for sessions/panes over the pane host.
App.wireDnd = function () {
  const host = $("#panes");
  const hasDrag = e => e.dataTransfer && (
    e.dataTransfer.types.includes("application/x-ds-session") ||
    e.dataTransfer.types.includes("application/x-ds-pane"));
  let dzIdle = 0;
  const armDzIdle = () => {   // failsafe: dragend can be lost when the source
    clearTimeout(dzIdle);     // element is detached mid-drag (sidebar re-render)
    dzIdle = setTimeout(() => Layout.hideDz(), 450);
  };
  host.addEventListener("dragover", e => {
    if (!hasDrag(e)) return;
    e.preventDefault();
    armDzIdle();
    const pane = e.target.closest(".pane");
    if (pane) {
      const z = Layout.zoneOf(e, pane);
      const moving = e.dataTransfer.types.includes("application/x-ds-pane");
      Layout.showDz(pane, z, moving);
      e.dataTransfer.dropEffect = moving ? "move" : "copy";
    } else Layout.hideDz();
  });
  host.addEventListener("dragleave", e => {
    if (!host.contains(e.relatedTarget)) Layout.hideDz();
  });
  document.addEventListener("dragover", e => {
    if (hasDrag(e) && !e.target.closest("#panes")) Layout.hideDz();
  });
  host.addEventListener("drop", e => {
    const sess = e.dataTransfer.getData("application/x-ds-session");
    const mv = e.dataTransfer.getData("application/x-ds-pane");
    if (!sess && !mv) return;
    e.preventDefault();
    Layout.hideDz();
    const pane = e.target.closest(".pane");
    const zone = pane ? Layout.zoneOf(e, pane) : "c";
    // accidental-drag guard: a drop counts only if the pointer dwelled in
    // this zone ≥120ms (overlay visible) or travelled ≥150px total. A click
    // that drifts a few px and releases instantly is a click, not a dock.
    const dwell = pane ? Date.now() - (pane._dzT || 0) : 0;
    const dist = App._d0 ? Math.hypot(e.clientX - App._d0.x, e.clientY - App._d0.y) : 0;
    if (pane && pane._dzZone !== zone) { /* zone changed between last dragover and drop — treat as fresh */ }
    if (!(dwell >= 120 || dist >= 150)) return;
    if (sess) {
      try { App.dropSession(JSON.parse(sess), pane?.id || null, zone); }
      catch { /* malformed payload */ }
    } else if (mv && App.panes[mv]) {
      if (pane && mv === pane.id) return;
      Layout.move(mv, pane?.id || null, zone);
      App.focusPane(mv);
      App.saveSoon();
    }
  });
  document.addEventListener("dragend", () => Layout.hideDz());
  document.addEventListener("drop", e => { if (!e.target.closest("#panes")) Layout.hideDz(); });
};

App.deleteSession = async function (row) {
  if (!confirm(`Delete session "${row.title || row.id}"?`)) return;
  const sess = Object.values(App.panes).find(s => s.attached);
  if (!sess) { toast("No ACP channel open — open any session, then delete", true); return; }
  try {
    await sess.conn.deleteSession(row.id);
    toast("Deleted " + (row.title || row.id));
    Sidebar.refreshSoon();
  } catch (e) { toast("delete: " + e.message, true); }
};

// ---------- chrome ----------

App.toggleSidebar = function () {
  const sb = $("#sidebar");
  sb.classList.toggle("hidden");
  App.saveSoon();
};

App.toggleConsole = function () {
  const show = $("#consoleDrawer").classList.contains("hidden");
  const sel = $("#cdPane");
  sel.innerHTML = `<option value="*">all panes</option>` +
    Object.keys(App.panes).map(p => `<option value="${p}">${p}</option>`).join("");
  sel.onchange = () => AcpConsole.renderTail();
  AcpConsole.toggle(show);
};

App.zoom = function (d) {
  App._zoom = d === 0 ? 1 : Math.min(2, Math.max(0.5, (App._zoom || 1) + d));
  document.body.style.zoom = App._zoom;
};

App.toggleLinksExternal = function () {
  App.linksExternal = !App.linksExternal;
  Bridge.send({ kind: "linksExternal", value: App.linksExternal });
  App.saveSoon();
  toast("Links now open in " + (App.linksExternal ? "your browser" : "the built-in viewer"));
};

App.paste = async function () {
  const r = await Bridge.request("clipboard.read").catch(() => null);
  const text = r?.text || "";
  if (!text) return;
  const inp = document.activeElement?.classList?.contains("c-input")
    ? document.activeElement : $(".pane .c-input");
  if (!inp) return;
  const s = inp.selectionStart ?? inp.value.length;
  const epos = inp.selectionEnd ?? s;
  inp.value = inp.value.slice(0, s) + text + inp.value.slice(epos);
  inp.dispatchEvent(new Event("input"));
  inp.focus();
};

App.about = function () {
  toast("NOtANide — a Devin agent console without the 4 GB ceiling. " +
    "Speaks ACP directly to devin.exe. " + ($("#devinVer").textContent || ""));
};

// ---------- state ----------

// ---------- session list organization (pins / colors / archive) ----------

App.COLORS = ["#4ec98a", "#5b8dd9", "#d8a04a", "#e0605e",
              "#b48ce8", "#8ad4d0", "#e08ab0", "#e0e0e0"];

App.togglePin = function (sid) {
  if (!App.pins) App.pins = new Set();
  if (App.pins.has(sid)) App.pins.delete(sid); else App.pins.add(sid);
  App.saveSoon();
  Sidebar.render();
};

App.setColor = function (sid, c) {
  if (!App.colors) App.colors = {};
  if (c) App.colors[sid] = c; else delete App.colors[sid];
  App.saveSoon();
  Sidebar.render();
};

// archive writes Devin's own annotation store (state.vscdb
// localSessionAnnotations) — the same flag the IDE's Archive menu sets.
// sessions.hidden stays as a fallback hide, but the annotation is what the
// real IDE shows as "Archived".
App.annotate = async function (sid, patch) {
  const r = await Bridge.request("db.annotate", { sid, ...patch }).catch(e => ({ err: String(e) }));
  if (r?.err) { toast("annotate: " + r.err, true); return false; }
  return true;
};
App.setArchived = async function (row, hidden) {
  const ok = await App.annotate(row.id, { archived: hidden });
  if (!ok) return;
  row.annArchived = hidden;
  toast(hidden ? `Archived "${row.title || row.id}"` : `Unarchived "${row.title || row.id}"`);
  Sidebar.render();
};

// ---------- rename / folders / child sessions ----------

// Devin parity: _cognition.ai/session/rename, but the wire call only
// reaches sessions loaded in an acp process — everything else writes
// sessions.title directly (same column the wire call updates).
App.renameSession = function (row, anchor) {
  Popup.prompt(anchor, "Rename session", async v => {
    v = (v || "").trim();
    if (!v || v === row.title) return;
    const sess = Object.values(App.panes)
      .find(s => s.sessionId === row.id && s.attached && s.conn?.alive);
    let wired = false;
    if (sess) {
      try { await sess.conn.renameSession(row.id, v); wired = true; }
      catch { /* unloaded/locked in this process → db write below */ }
    }
    if (!wired) {
      const r = await Bridge.request("db.rename", { sid: row.id, title: v }).catch(e => ({ err: String(e) }));
      if (r?.err) { toast("rename: " + r.err, true); return; }
    }
    row.title = v;
    const pid = App.paneBySid[row.id];
    if (pid && App.panes[pid]) { App.panes[pid].title = v; App.panes[pid].paintHeader?.(); }
    toast(`Renamed to "${v}"`);
    Sidebar.refresh();
    App.saveSoon();   // pane titles ride the panes array
  });
};

// Folders write through to Devin's annotation store (localFolderDirectory
// + per-session folder fields) — the same data the IDE's sidebar reads.
App.newFolder = function (anchor, cb) {
  Popup.prompt(anchor, "New folder name", async v => {
    v = (v || "").trim();
    if (!v) return;
    if ((App.folders ||= {})[v] || (Sidebar.folders || []).includes(v)) { toast(`Folder "${v}" already exists`, true); return; }
    App.folders[v] = { collapsed: false };
    const names = [...new Set([...(Sidebar.folders || []), ...Object.keys(App.folders)])];
    await Bridge.request("db.setFolders", { names }).catch(() => null);
    App.saveSoon(); Sidebar.refreshSoon();
    cb && cb(v);
  });
};
App.renameFolder = function (old, anchor) {
  Popup.prompt(anchor, "Rename folder", async v => {
    v = (v || "").trim();
    if (!v || v === old) return;
    if (App.folders[v] || (Sidebar.folders || []).includes(v)) { toast(`Folder "${v}" already exists`, true); return; }
    App.folders[v] = App.folders[old] || { collapsed: false };
    delete App.folders[old];
    // re-point every member's annotation
    for (const r of Sidebar.rows)
      if (r.folder === old) { r.folder = v; await App.annotate(r.id, { folder: v }); }
    for (const sid of Object.keys(App.folderOf || {}))
      if (App.folderOf[sid] === old) { App.folderOf[sid] = v; await App.annotate(sid, { folder: v }); }
    const names = [...new Set([...(Sidebar.folders || []).map(n => n === old ? v : n), v])];
    await Bridge.request("db.setFolders", { names }).catch(() => null);
    App.saveSoon(); Sidebar.refreshSoon();
  });
};
App.deleteFolder = function (name) {
  // Devin parity: sessions survive, only the grouping goes away.
  if (!confirm(`Delete folder "${name}"? Its sessions stay in the list.`)) return;
  delete App.folders[name];
  const members = Sidebar.rows.filter(r => r.folder === name);
  const locals = Object.keys(App.folderOf || {}).filter(sid => App.folderOf[sid] === name);
  (async () => {
    for (const r of members) { r.folder = null; await App.annotate(r.id, { folder: "" }); }
    for (const sid of locals) { delete App.folderOf[sid]; await App.annotate(sid, { folder: "" }); }
    const names = (Sidebar.folders || []).filter(n => n !== name);
    await Bridge.request("db.setFolders", { names }).catch(() => null);
    App.saveSoon(); Sidebar.refreshSoon();
  })();
};
App.moveToFolder = function (sid, folder) {
  App.folderOf ||= {};
  if (folder) App.folderOf[sid] = folder; else delete App.folderOf[sid];
  const row = Sidebar.rows.find(r => r.id === sid);
  if (row) row.folder = folder || null;
  App.annotate(sid, { folder: folder || "" });   // "" clears the field
  App.saveSoon(); Sidebar.render();
};

// Child sessions: session/fork is absent from this build, so a child is a
// fresh session that inherits the parent's cwd + workspace dirs, linked in
// App.parents for nesting + parent↔child navigation (Devin-parity UI).
App.newChild = function (row) {
  let wdirs = [];
  try { wdirs = JSON.parse(row.wdirs || "[]"); } catch { }
  App.openPane({
    cwd: row.dir, additionalDirs: wdirs,
    parentOf: row.id, folder: row.folder || (App.folderOf || {})[row.id],
    title: (row.title || baseName(row.dir) || "session") + " · child",
    forcePane: true,
  });
  toast(`Child session of "${row.title || row.id}"`);
};
App.childrenOf = function (sid) {
  const out = [];
  for (const [kid, par] of Object.entries(App.parents || {}))
    if (par === sid) out.push(kid);
  return out;
};

App.saveSoon = function () {
  clearTimeout(App._saveT);
  App._saveT = setTimeout(() => {
    const panes = Object.values(App.panes)
      .filter(s => s.sessionId || s.cwd)
      .map(s => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title }));
    Bridge.send({
      kind: "state.set",
      json: JSON.stringify({
        panes,
        layout: Layout.serialize(),
        sidebar: !$("#sidebar").classList.contains("hidden"),
        zoom: App._zoom || 1,
        linksExternal: !!App.linksExternal,
        historyHours: App.historyHours || 0,
        historySel: App.historySel || "0",
        acuPrice: App.acuPrice || 2.25,
        modelPrices: App.modelPrices || {},
        filters: App.filters || [],
        sbSpec: App.sbSpec || null,
        pins: [...(App.pins || [])],
        colors: App.colors || {},
        folders: App.folders || {},
        sbGroups: App.sbGroups || {},
        animFx: App.animFx !== false,
        compactList: !!App.compactList,
        folderOf: App.folderOf || {},
        parents: App.parents || {},
      }),
    });
  }, 600);
};

// ---------- splitters live in layout.js (tree-aware, both directions) ----------

// ---------- global hotkeys ----------
// Devin-parity keys live in composer.js (Enter/Ctrl+Enter/Esc/↑↓/Ctrl+C/
// Shift+Tab/Alt+T/Ctrl+R/Ctrl+G/!/@). These are OUR app-level bindings —
// Devin's docs define no equivalents, so the map is ours.
document.addEventListener("keydown", e => {
  const tag = (e.target.tagName || "").toLowerCase();
  const typing = tag === "input" || tag === "textarea" || e.target.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === "Tab") {           // Ctrl(+Shift)+Tab — cycle panes
    e.preventDefault(); App.cyclePane(e.shiftKey ? -1 : 1); return;
  }
  if (e.key === "?" && !typing && !mod) { e.preventDefault(); Shortcuts.open(); return; }
  if (e.key === "Escape" && !typing &&
      $("#emptyHint").classList.contains("ovl")) { e.preventDefault(); App.hideEmpty(); return; }
  if (!mod || e.altKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.shiftKey) {
    if (k === "d") { e.preventDefault(); DbTools.open(); }   // Ctrl+Shift+D — database tools
    return;
  }
  switch (k) {
    case "n": e.preventDefault(); App.newSession(); break;
    case "w": if (!typing) { e.preventDefault(); App.closeFocused(); } break;
    case "b": if (!typing) { e.preventDefault(); App.toggleSidebar(); } break;
    case "m": if (!typing) { e.preventDefault(); McpTools.open(); } break;
    case "k": e.preventDefault(); App.openPalette(); break;
    case "`": e.preventDefault(); App.toggleConsole(); break;
    case "/": e.preventDefault(); Shortcuts.open(); break;
  }
});

document.addEventListener("DOMContentLoaded", () => App.boot());
