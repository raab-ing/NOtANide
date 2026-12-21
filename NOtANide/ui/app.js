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
    <span class="fico">${I('folder')}</span>
    <span class="ttl"></span>
    <span class="dir"></span>
    <span class="lock" style="display:none" title="Opened in another process — read-only live view. Take over reclaims it if that process has exited; otherwise close it there first.">${I('lock')} locked elsewhere</span>
    <span class="subs" style="display:none" title="Subagents spawned under this session"></span>
    <span class="goal" style="display:none"></span>
    <span class="spacer"></span>
    <button class="take">Take over</button>
    <button class="pmenu" title="Session actions">${I('dotsH')}</button>
    <button class="pop" title="Focus">${I('focus')}</button>
    <button class="x" title="Close panel">${I('x')}</button>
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
      <span class="chip model" title="Model"><span class="lbl">Model</span><span class="caret">${I('chevD')}</span></span>
      <button class="c-stat idle" title="Context usage — click for details"><span class="cwrap"><span class="cringbox"><svg class="cring" viewBox="0 0 26 26" aria-hidden="true"><circle class="cring-bg" cx="13" cy="13" r="10"/><circle class="cring-arc" cx="13" cy="13" r="10"/></svg><span class="pulse"></span></span><span class="cpct"></span></span><span class="slab"></span></button>
      <button class="c-send" title="Send">${I('send')}</button>
    </div>
  </footer>`;

App.boot = async function () {
  Menus.init();
  Sidebar.init();
  Bridge.onMessage(m => App.onHost(m));
  Bridge.send({ kind: "devinInfo" });
  setInterval(() => { if (!document.hidden) Bridge.send({ kind: "memory" }); }, 4000);
  $("#navBack").onclick = () => App.cyclePane(-1);
  $("#navFwd").onclick = () => App.cyclePane(1);
  // right-click ‹ › → the pane list itself (the glyphs read as browser nav
  // otherwise — this gives them a discoverable meaning)
  const paneList = e => {
    e.preventDefault();
    const ids = Layout.leaves().filter(p => App.panes[p]);
    if (!ids.length) return;
    Popup.show(e.currentTarget, [
      { header: "Panes" },
      ...ids.map(id => ({
        label: App.panes[id].title || id, icon: I("panes"),
        checked: () => App.focused === id,
        onClick: () => App.focusPane(id),
      }))]);
  };
  $("#navBack").oncontextmenu = paneList;
  $("#navFwd").oncontextmenu = paneList;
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
  $("#cdQ").oninput = () => AcpConsole.renderTail();
  $("#cdWrap").onclick = () => $("#cdBody").classList.toggle("wrap");
  $("#cdCopy").onclick = async e => {
    const b = e.currentTarget;
    await navigator.clipboard.writeText($("#cdBody").innerText || "");
    b.innerHTML = I("check");
    setTimeout(() => { b.innerHTML = I("copy"); }, 900);
  };
  $$(".cd-lv").forEach(b => b.onclick = () => {
    b.classList.toggle("on");
    AcpConsole.lv[b.dataset.lv] = b.classList.contains("on");
    AcpConsole.renderTail();
  });
  $("#wMin").onclick = () => Bridge.send({ kind: "win.min" });
  $("#wMax").onclick = () => Bridge.send({ kind: "win.max" });
  $("#wCls").onclick = () => Bridge.send({ kind: "win.close" });
  $("#sbToggle").onclick = () => App.toggleSidebar();
  const brand = $("#tbBrand");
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

  // Edge resize: the WebView child covers the whole window, and on runtime
  // ≥155 it owns WM_NCHITTEST regardless of IsNonClientRegionSupportEnabled —
  // WindowChrome's border zone never sees a hit, so edge-resize is dead.
  // Detect the outer 8px in JS: html.edge-* class gives the resize cursor,
  // pointerdown → win.resize → WM_NCLBUTTONDOWN with the HT zone → native
  // modal sizing loop (same mechanism as win.drag).
  const EDGE = 8;
  const HTZONE = { n: 12, s: 15, w: 10, e: 11, nw: 13, ne: 14, sw: 16, se: 17 };
  const edgeZone = e => {
    const w = innerWidth, h = innerHeight;
    const l = e.clientX < EDGE, r = e.clientX > w - EDGE;
    const t = e.clientY < EDGE, b = e.clientY > h - EDGE;
    return t && l ? "nw" : t && r ? "ne" : b && l ? "sw" : b && r ? "se"
      : t ? "n" : b ? "s" : l ? "w" : r ? "e" : "";
  };
  let _edge = "";
  document.addEventListener("pointermove", e => {
    const z = App._winMax ? "" : edgeZone(e);
    if (z === _edge) return;
    _edge = z;
    const de = document.documentElement;
    de.className = de.className.replace(/\s*edge-\w+/g, "");
    if (z) de.classList.add("edge-" + z);
  }, true);
  document.addEventListener("pointerdown", e => {
    if (e.button !== 0 || App._winMax) return;
    const z = edgeZone(e);
    if (!z) return;
    if (e.target.closest("button,select,input,a,textarea,[contenteditable],.sb-item,.eh-card,.splitter,[draggable]")) return;
    e.preventDefault();
    Bridge.send({ kind: "win.resize", zone: HTZONE[z] });
  }, true);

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
  App.tipsHidden = !!saved.tipsHidden;
  App.sound = saved.sound !== false;
  App.order = saved.order || {};
  App.cardList = !!saved.cardList;
  App.lastSlash = saved.lastSlash || "";
  App.lastModel = saved.lastModel || "";
  App.remoteHosts = saved.remoteHosts || [];
  App.applyCompact = () => $("#sidebar")?.classList.toggle("compact", App.compactList);
  App.applyCompact();
  App.animFx = saved.animFx !== false;   // ambient glass/motion layer (gear → Ambient FX)
  App.applyFx = () => document.body.classList.toggle("fx", App.animFx !== false);
  App.applyFx();
  App.folderOf = saved.folderOf || {};   // {sid: folderName}
  App.parents = saved.parents || {};     // {childSid: parentSid}
  App.lib = saved.lib || {};             // Library hub: og-image cache, dismissed suggestions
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

  // remote hosts flagged connect-on-startup — fire-and-forget probes
  Remote.boot();

  // empty-state actions
  $("#ehNew").onclick = () => App.newSession();
  $("#ehDensity").onclick = () => {
    App.cardList = !App.cardList; App.saveSoon(); App.renderEmpty();
  };
  const browseAll = e => {
    const items = Sidebar.rows.slice(0, 200).map(r => ({
      label: r.title || baseName(r.dir) || r.id, desc: baseName(r.dir),
      onClick: () => App.openSession(r),
    }));
    if (items.length) Popup.showSearch(e.currentTarget, "Session", items);
    else App.newSession();
  };
  $("#ehPick").onclick = browseAll;
  $("#ehBrowse").onclick = browseAll;
  // tips line — dismissible once, stays dismissed
  if (App.tipsHidden) $("#ehTips")?.classList.add("hidden");
  $("#ehTipsX").onclick = () => {
    App.tipsHidden = true;
    $("#ehTips").classList.add("hidden");
    App.saveSoon();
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
  grid.classList.toggle("list", !!App.cardList);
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
        `<div class="ec-s"></div><span class="ec-go">${I('chevR')}</span>`;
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
      if (s) { s.conn?.markDead?.(); s.onAgentExit(m.code); }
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
      App._winMax = !!m.maximized;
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
  el.classList.toggle("hasperm", !!perm);
  if (!run && !perm) { el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  el.innerHTML = (perm ? `<span class="aperm"><i>${I('warn')}</i>${perm}</span>` : "") +
    (run ? `<span class="arun"><i>●</i>${run}</span>` : "");
};

// green flash on the sidebar row + home card when an unfocused session ends,
// plus the full attention kit: toast, chime, and a taskbar flash when the
// window itself doesn't have focus
App.flashDone = function (sid) {
  if (!sid) return;
  for (const n of [App._ehCards?.get(sid),
    document.querySelector(`.sb-item[data-sid="${CSS.escape(sid)}"]`)]) {
    if (!n) continue;
    n.classList.remove("done"); void n.offsetWidth; n.classList.add("done");
    setTimeout(() => n.classList.remove("done"), 2400);
  }
  const s = Object.values(App.panes).find(p => p.sessionId === sid);
  if (s) {
    const dur = s.runStart ? " in " + fmtDur(Date.now() - s.runStart) : "";
    toast(`${s.title || "Session"} — done${dur}`);
  }
  App.chime();
  if (!document.hasFocus()) Bridge.send({ kind: "win.flash" });
};

// two-blip completion chime — WebAudio, no assets; gear ▸ "Completion chime"
let _ac;
App.chime = function () {
  if (App.sound === false) return;
  try {
    _ac = _ac || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = _ac.currentTime;
    for (const [f, dt] of [[784, 0], [1047, 0.09]]) {
      const o = _ac.createOscillator(), g = _ac.createGain();
      o.frequency.value = f; o.type = "sine";
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.06, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.22);
      o.connect(g); g.connect(_ac.destination);
      o.start(t0 + dt); o.stop(t0 + dt + 0.25);
    }
  } catch { /* no audio device — fine */ }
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
  items.push({ hint: `<kbd>Ctrl+K</kbd> toggle · <kbd>↑↓</kbd> navigate · <kbd>↵</kbd> select` });
  Popup.showSearch($("#palette"), "sessions & commands", items);
};

// ---------- panes ----------

// shared pane chrome: close/focus/takeover + header drag-to-dock. Re-bound
// after innerHTML swaps (swapPane) — the section-level mousedown survives
// innerHTML rewrites so it's only added once.
App._wireChrome = function (paneId, sec, sess) {
  $(".x", sec).onclick = () => App.closePane(paneId);
  $(".pop", sec).onclick = () => App.zoomPane(paneId);
  $(".take", sec).onclick = () => sess.takeOver();
  $(".pmenu", sec).onclick = e => {
    const items = [{ header: sess.title || "session" }];
    if (sess.sessionId) {
      items.push(
        { label: "Steps — rewind / fork", icon: I("steps"), onClick: () => window.Steps?.open(sess) },
        { label: "Agent config — rules / hooks / plugins", icon: I("rules"), onClick: () => WireLists?.open(sess, "rules") },
        { label: "Rename…", icon: I("edit"), onClick: () => App.renameSession({ id: sess.sessionId, title: sess.title }, $(".ttl", sec)) },
        { label: "Export transcript", icon: I("export"), onClick: () => App.exportSession?.(sess) },
        { label: "Share session", icon: I("share"), onClick: async () => {
          const r = await sess.conn.call("_cognition.ai/session/share", { sessionId: sess.sessionId }, 30000)
            .catch(e => ({ err: String(e && e.message || e) }));
          if (!r || r.err) { toast("share: " + (r?.err || "failed"), true); return; }
          if (r.url) Bridge.request("clipboard.write", { text: r.url }).catch(() => {});
          toast(r.url ? "share link copied" : "shared (id " + (r.shareId || "") + ")");
        } },
        { label: "Copy session id", icon: I("copy"), onClick: () => Bridge.request("clipboard.write", { text: sess.sessionId }) },
      );
      if (sess.conn?.alive && !sess.readOnly)
        items.push({ label: "Fork session", icon: I("fork"), onClick: () => window.Steps?.open(sess) });
    } else items.push({ label: "no live session", dis: true });
    Popup.show(e.currentTarget, items);
  };
  const ttl = $(".ttl", sec);
  if (ttl) ttl.ondblclick = e => {
    e.preventDefault();
    if (sess.sessionId) App.renameSession({ id: sess.sessionId, title: sess.title }, ttl);
  };
  sec.addEventListener("auxclick", e => {
    if (e.button === 1 && e.target.closest(".x")) App.closePane(paneId);
  });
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
  const host = row.host ? Remote.byId(row.host) : null;
  const info = { sessionId: row.id, cwd: row.dir, title: row.title, host };
  const ids = Object.keys(App.panes);
  if (!ids.length) return App.openPane(info);
  const target = App.focused && App.panes[App.focused] ? App.focused : ids[0];
  if (App.panes[target].running) {
    toast(`"${App.panes[target].title || "Focused pane"}" is mid-turn — opened in a new pane instead`);
    return App.openPane(info);
  }
  return App.swapPane(target, info);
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
  if (App.zoomed === paneId) { App.zoomed = null; App.applyZoom(); }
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
  // focusing elsewhere while zoomed restores the grid first
  if (App.zoomed && App.zoomed !== paneId) { App.zoomed = null; App.applyZoom(); }
  App.focused = paneId;
  App.panes[paneId]?.clearUnread?.();
  Bridge.send({ kind: "win.title",
    title: "NOtANide" + (App.panes[paneId]?.title ? " — " + App.panes[paneId].title : "") });
  $$(".pane").forEach(p => p.classList.remove("focus"));
  const sec = document.getElementById(paneId);
  if (sec) sec.classList.add("focus");
};

// ▢ focus button = tmux-style zoom: the pane fills the panes area until
// toggled again (or focus moves to another pane). Transient — not saved.
App.zoomPane = function (paneId) {
  App.zoomed = App.zoomed === paneId ? null : paneId;
  App.applyZoom();
  if (App.zoomed) App.focusPane(paneId);
};
App.applyZoom = function () {
  $("#lroot")?.classList.toggle("zm", !!App.zoomed);
  $$(".pane").forEach(p => p.classList.toggle("zm-p", p.id === App.zoomed));
  $$(".pane .pop").forEach(b => {
    const on = b.closest(".pane")?.id === App.zoomed;
    b.classList.toggle("on", on);
    b.title = on ? "Restore layout" : "Focus — fill the window";
  });
  let zc = App._zc;
  if (!zc) {
    zc = App._zc = el("div", "zcrumb hidden");
    zc.title = "Restore layout";
    zc.onclick = () => { if (App.zoomed) App.zoomPane(App.zoomed); };
    $("#panes")?.appendChild(zc);
  }
  zc.classList.toggle("hidden", !App.zoomed);
  if (App.zoomed) {
    const t = App.panes[App.zoomed]?.title || App.zoomed;
    zc.innerHTML = `<b>${I('focus')}</b> ${esc(t)} — zoomed · click to restore`;
  }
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
  Popup.confirm(CtxMenu.at(), {
    title: "Delete session?",
    body: `"${row.title || row.id}" — this removes it from sessions.db permanently.`,
    ok: "Delete",
  }, async () => {
    const sess = Object.values(App.panes).find(s => s.attached);
    if (!sess) { toast("No ACP channel open — open any session, then delete", true); return; }
    try {
      await sess.conn.deleteSession(row.id);
      toast("Deleted " + (row.title || row.id));
      Sidebar.refreshSoon();
    } catch (e) { toast("delete: " + e.message, true); }
  });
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
  toast(`Zoom ${Math.round(App._zoom * 100)}%`);
  App.saveSoon();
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

App.about = function () { About.open(); };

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
  // remote rows only exist in the remote machine's db — a local db.rename
  // fallback would miss; the wire rename needs the session attached here.
  if (row.host && !Object.values(App.panes).some(s => s.sessionId === row.id && s.conn?.alive)) {
    toast("Attach the remote session to rename it — it lives on " + (Remote.byId(row.host)?.label || "the host"), true);
    return;
  }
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

App.exportSession = async function (sess) {
  if (!sess?.sessionId) return;
  const r = await sess.conn.call("_cognition.ai/diagnostics/sessionExport",
    { sessionId: sess.sessionId }, 60000).catch(e => ({ err: String(e && e.message || e) }));
  if (!r || r.err) { toast("export failed: " + (r?.err || "no response"), true); return; }
  const pick = await Bridge.request("fs.save", {
    title: "Export transcript",
    name: (sess.title || sess.sessionId).replace(/[\\/:*?"<>|]/g, "-") + ".json",
    filter: "JSON|*.json|All files|*.*",
  }, 120000).catch(() => null);
  if (!pick?.path) return;
  const w = await Bridge.request("fs.write", { path: pick.path, text: JSON.stringify(r, null, 1) }).catch(e => ({ err: String(e) }));
  toast(w?.err ? "write failed: " + w.err : "exported → " + pick.path, !!w?.err);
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
  Popup.confirm(CtxMenu.at(), {
    title: `Delete folder "${name}"?`,
    body: "Its sessions stay in the list — only the grouping goes away.",
    ok: "Delete",
  }, () => {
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
  });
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
        sound: App.sound !== false,
        compactList: !!App.compactList,
        order: App.order || {},
        cardList: !!App.cardList,
        lastSlash: App.lastSlash || "",
        lastModel: App.lastModel || "",
        remoteHosts: App.remoteHosts || [],
        folderOf: App.folderOf || {},
        parents: App.parents || {},
        tipsHidden: !!App.tipsHidden,
        lib: App.lib || {},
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
  if (!typing && !mod && ["PageUp", "PageDown", "Home", "End"].includes(e.key)) {
    const st = App.panes[App.focused]?.view?.stream;
    if (!st) return;
    e.preventDefault();
    if (e.key === "PageUp") st.scrollTop -= st.clientHeight * 0.9;
    else if (e.key === "PageDown") st.scrollTop += st.clientHeight * 0.9;
    else if (e.key === "Home") st.scrollTop = 0;
    else st.scrollTop = st.scrollHeight;
    return;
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
    // zoom is browser-convention: works even while the composer has focus
    case "=": case "+": e.preventDefault(); App.zoom(0.1); break;
    case "-": e.preventDefault(); App.zoom(-0.1); break;
    case "0": e.preventDefault(); App.zoom(0); break;
  }
});

document.addEventListener("DOMContentLoaded", () => App.boot());
