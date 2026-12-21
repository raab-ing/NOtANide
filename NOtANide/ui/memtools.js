// memtools.js — two inspectors behind the topbar telemetry chips.
//   cpu chip → open()          : process trees of everything Devin started
//   mem chip → openBreakdown() : what makes up the chip's MB number
// sys.procs bridge → Toolhelp trees rooted at every devin*.exe (our agents,
// the real IDE's) + this app's own tree. Read-only — killing a mid-tool
// child can wedge its agent, so there is no kill affordance.
// Masters (rows with children) and section headers carry a collapse caret;
// state persists across the 4s auto-refresh via `collapsed` (pid / sec:<id>).
const MemTools = (() => {
  const $ = (s, r = document) => r.querySelector(s);
  const el = (t, c, txt) => { const e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; };
  let root = null, broot = null, timer = null, btimer = null;
  const collapsed = new Set();
  let lastRoots = null;
  let sortMode = "cpu";   // "cpu" | "mem" — set by which chip opened the inspector

  const mb = ws => (ws / 1048576).toFixed(0) + " MB";
  const paneTitle = paneId => {
    const s = App.panes[paneId];
    return s ? (s.title || s.sessionId || paneId) : paneId;
  };
  const procRole = k => {
    const t = (k.cmdline || "").match(/--type=([^\s"]+)/);
    if (!t) return "browser";
    if (t[1] === "utility") {
      const sub = (k.cmdline || "").match(/--utility-sub-type=([^\s"]+)/);
      return sub ? "utility · " + sub[1].split(".").pop().replace(/_mojom_.*/, "") : "utility";
    }
    return t[1].replace("-process", "").replace("crashpad-handler", "crashpad");
  };

  // sys.procs kids arrive flat with ppid + a coarse depth tag — rebuild the
  // real hierarchy from ppid and emit DFS rows: [{k,depth,hasKids,nKids,hidden}].
  // hidden = under a collapsed master. Roots = nodes whose ppid isn't in the set.
  // sortKey orders siblings (and feeds section ordering) by subtree aggregate.
  function treeify(kids, sortKey) {
    const pids = new Set(kids.map(k => k.pid));
    const byParent = new Map();
    for (const k of kids) {
      const p = k.ppid || 0;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(k);
    }
    if (sortKey) {
      const aggOf = k => k._agg ??= sortKey(k) + (byParent.get(k.pid) || []).reduce((a, c) => a + aggOf(c), 0);
      for (const k of kids) if (!pids.has(k.ppid || 0)) aggOf(k);
      for (const arr of byParent.values()) arr.sort((a, b) => (b._agg || 0) - (a._agg || 0));
    }
    const out = [];
    const walk = (k, d, hidden) => {
      const sub = byParent.get(k.pid) || [];
      const h = hidden || collapsed.has(k.pid);
      out.push({ k, depth: d, hasKids: sub.length > 0, nKids: sub.length, hidden });
      for (const c of sub) walk(c, d + 1, h);
    };
    for (const k of kids.filter(k => !pids.has(k.ppid || 0))
      .sort((a, b) => (b._agg || 0) - (a._agg || 0))) walk(k, k.depth | 0, false);
    return out;
  }

  function caret(key) {
    const cg = el("i", "mem-cg");
    cg.innerHTML = I("chevD");
    if (collapsed.has(key)) cg.classList.add("rot");
    cg.onclick = e => { e.stopPropagation(); toggle(key); };
    return cg;
  }
  const toggle = key => { collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key); rerender(); };
  function rerender() {
    if (!lastRoots) return;
    render(lastRoots); renderBreak(lastRoots);
  }

  function procRow(node, cells, dimmed) {
    const k = node.k;
    const tr = el("tr"); if (dimmed) tr.className = "mem-dim";
    const n = el("td", "mem-name");
    n.style.paddingLeft = (10 + node.depth * 14) + "px";
    if (node.hasKids) n.appendChild(caret(k.pid));
    n.appendChild(document.createTextNode((node.depth ? "└ " : "") + (k.exe || "?") +
      (collapsed.has(k.pid) && node.nKids ? ` +${node.nKids}` : "")));
    n.title = k.cmdline || "";
    tr.appendChild(n);
    for (const c of cells) tr.appendChild(c);
    if (k.cmdline) tr.title = k.cmdline;
    return tr;
  }

  function secRow(tb, key, label, colSpan) {
    const hr = el("tr", "mem-sec mem-col");
    const hc = el("td", "", label); hc.colSpan = colSpan;
    hc.prepend(caret(key));
    hc.onclick = () => toggle(key);
    hr.appendChild(hc); tb.appendChild(hr);
    return !collapsed.has(key);
  }

  // ---------- cpu chip: the full process inspector ----------

  function open(mode) {
    if (mode) sortMode = mode;
    if (!root) build();
    showOverlay(root);
    refresh();
    clearInterval(timer);
    timer = setInterval(refresh, 4000);
  }
  function close() { clearInterval(timer); timer = null; root.classList.add("hidden"); }

  function build() {
    root = el("div", "dbtools hidden");
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Process inspector" style="width:min(760px,94vw)">
        <div class="dbt-head">
          <span class="dbt-title">Processes — everything Devin started</span>
          <span class="dbt-path" id="memNote"></span>
          <button class="dbt-x" id="memX" title="Close">${I('x')}</button>
        </div>
        <div class="dbt-twrap" id="memBody" style="max-height:60vh"><div class="dim">scanning…</div></div>
        <div class="dbt-foot">
          <span class="dbt-note">${I('chevD')} collapses a master process's subtree · orphaned tool children (their agent died but they didn't) lose the parent link and won't appear</span>
        </div>
      </div>`;
    $(".dbt-back", root).onclick = close;
    $("#memX", root).onclick = close;
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !root.classList.contains("hidden")) close(); });
    document.body.appendChild(root);
  }

  async function refresh() {
    const r = await Bridge.request("sys.procs", {}, 15000).catch(e => ({ err: String(e) }));
    if (r?.roots) lastRoots = r.roots;
    if (!root || root.classList.contains("hidden")) return;
    const body = $("#memBody", root);
    if (r?.err || !r?.roots) { body.innerHTML = `<div class="dim">${r?.err || "no data"}</div>`; return; }
    render(r.roots);
  }

  function render(roots) {
    const body = root && $("#memBody", root);
    if (!body) return;
    body.innerHTML = "";
    const key = sortMode === "mem" ? (k => k.ws || 0) : (k => k.cpu || 0);
    const t = el("table", "dbt-t mem-t");
    const th = el("thead");
    const hr = el("tr");
    hr.appendChild(el("th", "", "process"));
    hr.appendChild(el("th", "r", "pid"));
    const ramH = el("th", "r sortable" + (sortMode === "mem" ? " on" : ""));
    ramH.innerHTML = "RAM" + (sortMode === "mem" ? " " + I("chevD") : "");
    ramH.title = "Sort by memory";
    ramH.onclick = () => { sortMode = "mem"; rerender(); };
    const cpuH = el("th", "r sortable" + (sortMode === "cpu" ? " on" : ""));
    cpuH.innerHTML = "CPU" + (sortMode === "cpu" ? " " + I("chevD") : "");
    cpuH.title = "Sort by CPU";
    cpuH.onclick = () => { sortMode = "cpu"; rerender(); };
    hr.appendChild(ramH); hr.appendChild(cpuH);
    th.appendChild(hr); t.appendChild(th);
    const tb = el("tbody");
    let shown = 0;

    const srt = (a, b) =>
      (b.kids || []).reduce((x, k) => x + key(k), 0) - (a.kids || []).reduce((x, k) => x + key(k), 0);
    for (const ro of [...roots].sort(srt)) {
      const kids = ro.kids || [];
      if (!kids.length) continue;
      const total = kids.reduce((a, k) => a + (k.ws || 0), 0);
      const secKey = "sec:" + (ro.app ? "app" : ro.paneId ? "p" + ro.paneId : "x" + ro.pid);
      let label;
      if (ro.app) label = `this app — NOtANide + WebView2`;
      else if (ro.paneId) label = `agent · ${paneTitle(ro.paneId)}`;
      else label = `devin.exe · external (IDE / other host)`;
      if (!secRow(tb, secKey, `${label} — ${kids.length} proc${kids.length === 1 ? "" : "s"} · ${mb(total)}`, 4)) continue;

      for (const n of treeify(kids, key)) {
        if (n.hidden) continue;
        tb.appendChild(procRow(n, [
          el("td", "r", String(n.k.pid)),
          el("td", "r", mb(n.k.ws || 0)),
          el("td", "r", n.k.cpu == null ? "—" : n.k.cpu + "%"),
        ]));
        shown++;
      }
    }
    if (!shown) tb.innerHTML = `<tr><td class="dim" style="text-align:center">no processes found</td></tr>`;
    t.appendChild(tb); body.appendChild(t);
    $("#memNote", root).textContent = `— sorted by ${sortMode === "mem" ? "RAM" : "CPU"} · refreshed ${new Date().toLocaleTimeString()}`;
  }

  // ---------- mem chip: the composition of the number ----------

  function openBreakdown() {
    if (!broot) buildBreak();
    showOverlay(broot);
    brefresh();
    clearInterval(btimer);
    btimer = setInterval(brefresh, 4000);
  }
  function bclose() { clearInterval(btimer); btimer = null; broot.classList.add("hidden"); }

  function buildBreak() {
    broot = el("div", "dbtools hidden");
    broot.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Memory breakdown" style="width:min(620px,94vw)">
        <div class="dbt-head">
          <span class="dbt-title" id="mbTitle">Memory</span>
          <span class="dbt-path" id="mbNote"></span>
          <button class="dbt-x" id="mbX" title="Close">×</button>
        </div>
        <div class="dbt-twrap" id="mbBody" style="max-height:60vh"><div class="dim">scanning…</div></div>
        <div class="dbt-foot">
          <span class="dbt-note">working set = RAM currently resident · ${I('chevD')} collapses a master's children · spawned tools aren't in the chip number</span>
        </div>
      </div>`;
    $(".dbt-back", broot).onclick = bclose;
    $("#mbX", broot).onclick = bclose;
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !broot.classList.contains("hidden")) bclose(); });
    document.body.appendChild(broot);
  }

  async function brefresh() {
    const r = await Bridge.request("sys.procs", {}, 15000).catch(e => ({ err: String(e) }));
    if (r?.roots) lastRoots = r.roots;
    if (!broot || broot.classList.contains("hidden")) return;
    const body = $("#mbBody", broot);
    if (r?.err || !r?.roots) { body.innerHTML = `<div class="dim">${r?.err || "no data"}</div>`; return; }
    renderBreak(r.roots);
  }

  function renderBreak(roots) {
    const body = broot && $("#mbBody", broot);
    if (!body) return;
    const m = App._lastMem || {};
    const app = roots.find(ro => ro.app);
    const agents = roots.filter(ro => ro.paneId);
    const appTree = treeify(app?.kids || []);
    const nativeNodes = appTree.filter(n => n.depth === 0);
    const webNodes = appTree.filter(n => n.depth > 0);

    const native = nativeNodes.reduce((a, n) => a + (n.k.ws || 0), 0);
    const web = webNodes.reduce((a, n) => a + (n.k.ws || 0), 0);
    const agentSet = agents.reduce((a, ro) => {
      const head = (ro.kids || []).find(k => !(k.depth | 0));
      return a + (head?.ws || 0);
    }, 0);
    const agentTools = agents.reduce((a, ro) =>
      a + (ro.kids || []).filter(k => (k.depth | 0) > 0).reduce((x, k) => x + (k.ws || 0), 0), 0);
    const chip = native + web + agentSet;
    const total = chip || 1;

    $("#mbTitle", broot).textContent = `Memory — ${mb(chip)} this app`;
    $("#mbNote", broot).textContent = `refreshed ${new Date().toLocaleTimeString()}`;

    body.innerHTML = "";
    const bar = el("div", "membar");
    for (const [v, cls] of [[native, "mn"], [web, "mw"], [agentSet, "ma"]]) {
      if (v <= 0) continue;
      const seg = el("i", cls); seg.style.width = (v / total * 100) + "%"; bar.appendChild(seg);
    }
    body.appendChild(bar);
    const leg = el("div", "membar-leg");
    leg.innerHTML =
      `<span><i class="mn"></i>native ${mb(native)} (${(native / total * 100).toFixed(0)}%)</span>` +
      `<span><i class="mw"></i>webview ${mb(web)} (${(web / total * 100).toFixed(0)}%)</span>` +
      `<span><i class="ma"></i>agents ${mb(agentSet)} (${(agentSet / total * 100).toFixed(0)}%)</span>`;
    body.appendChild(leg);

    const t = el("table", "dbt-t mem-t");
    const tb = el("tbody");

    // this process
    if (secRow(tb, "sec:native", `this process — ${mb(native)}`, 3)) {
      for (const n of nativeNodes) {
        tb.appendChild(procRow(n, [el("td", "mem-role", `pid ${n.k.pid}`), el("td", "r", mb(n.k.ws || 0))]));
        if (m.gcHeap > 0 && !collapsed.has(n.k.pid)) {
          const tr = el("tr", "mem-dim");
          const td = el("td", "mem-name"); td.style.paddingLeft = "24px";
          td.textContent = `of which .NET managed heap`;
          tr.append(td, el("td", "", ""), el("td", "r", mb(m.gcHeap)));
          tb.appendChild(tr);
        }
      }
    }

    // WebView2 — the browser proc is the master, gpu/renderer/utility under it
    if (webNodes.length && secRow(tb, "sec:web", `WebView2 — ${mb(web)} · ${webNodes.length} procs`, 3)) {
      for (const n of webNodes)
        if (!n.hidden) tb.appendChild(procRow(n, [el("td", "mem-role", procRole(n.k)), el("td", "r", mb(n.k.ws || 0))]));
    }

    // agents: devin.exe is the master (counted), spawned tools under it (not)
    for (const ro of agents) {
      const kids = ro.kids || [];
      const head = kids.find(k => !(k.depth | 0));
      if (!head) continue;
      const toolWs = kids.filter(k => (k.depth | 0) > 0).reduce((a, k) => a + (k.ws || 0), 0);
      if (secRow(tb, "sec:p" + ro.paneId, `agent · ${paneTitle(ro.paneId)} — ${mb(head.ws)}${toolWs ? ` · ${mb(toolWs)} in spawned tools` : ""}`, 3)) {
        for (const n of treeify(kids))
          if (!n.hidden) tb.appendChild(procRow(n, [el("td", "mem-role", n.depth ? "spawned tool" : "agent process"), el("td", "r", mb(n.k.ws || 0))], n.depth > 0));
      }
    }

    t.appendChild(tb); body.appendChild(t);
  }

  return { open, close, openBreakdown, bclose };
})();
