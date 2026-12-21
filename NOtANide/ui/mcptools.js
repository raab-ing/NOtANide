// mcptools.js — MCP server manager.
// Configured servers grouped by scope (user/project/local) with live status:
//   ● health probe (fs.exists for paths, where.exe for names, http.get for URLs)
//   ● "running on <pane>" when a sys.procs agent child cmdline matches
// Per-server: enable/disable toggle, expandable detail (env, cmdline, file,
// remove), in-place EDIT (command/args/env/disabled/rename), move/copy between
// scopes, stdio test-spawn (real MCP initialize handshake via stdin pipe).
// Registry browser with deduped latest versions, server-side search and
// one-click Install ▸ scope. Import/export JSON per scope. Table ⇄ card view.
"use strict";

const McpTools = (() => {
  let root, paths, rows = [], reg = null, regTimer = null, regGen = 0, editing = null;
  const expanded = new Set();     // "scope:name" — survives refresh
  const SCOPE_ORDER = ["user", "project", "local"];
  let view = localStorage.getItem("mcp_view") === "cards" ? "cards" : "table";

  const cfgFiles = () => {
    const cwd = focusedCwd();
    const files = [{ scope: "user", path: paths.devinData + "\\mcp_config.json" }];
    if (cwd) files.push(
      { scope: "project", path: cwd + "\\.devin\\mcp_config.json" },
      { scope: "local", path: cwd + "\\.devin\\mcp_config.local.json" });
    return files;
  };
  const focusedCwd = () => {
    const s = App.panes[App.focused || Object.keys(App.panes)[0]];
    return s?.cwd || "";
  };
  const paneTitle = paneId => {
    const s = App.panes[paneId];
    return s ? (s.title || s.sessionId || paneId) : paneId;
  };
  const rowKey = r => r.scope + ":" + r.name;
  const baseName = p => (p || "").replace(/\\/g, "/").split("/").pop();
  const escInInput = e => e.target && e.target.closest && e.target.closest("input,textarea,select");

  function open() {
    if (!root) build();
    showOverlay(root);
    refresh();
  }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="MCP servers" style="width:min(880px,95vw)">
        <div class="dbt-head"><span class="dbt-title">MCP servers</span>
          <span class="dbt-path" id="mcpSub">user + project scopes</span>
          <button class="dbt-refresh" id="mcpView" title="Toggle card/table view">▦</button>
          <button class="dbt-refresh" id="mcpRefresh" title="Re-read config + re-probe">↻</button>
          <button class="dbt-x">×</button></div>
        <div class="dbt-sec">Configured <span class="dbt-note" id="mcpCount"></span>
          <input id="mcpFilter" class="dbt-in mcp-filter" placeholder="filter…">
          <button class="dbt-badge mcp-open" id="mcpIoBtn" title="Import / export JSON">import · export</button></div>
        <div id="mcpIo" class="hidden">
          <textarea id="mcpIoText" class="dbt-in mcp-io" placeholder='paste {"mcpServers":{...}} or export output here' spellcheck="false"></textarea>
          <div class="dbt-add" style="margin-top:6px">
            <select id="mcpIoScope" class="dbt-in"><option value="user">user</option><option value="project">project</option><option value="local">local</option></select>
            <button id="mcpImp" class="dbt-badge mcp-open">import → scope</button>
            <button id="mcpExp" class="dbt-badge mcp-open">export scope → here</button>
            <button id="mcpExpClip" class="dbt-badge mcp-open">export → clipboard</button>
          </div>
        </div>
        <div class="dbt-twrap" id="mcpWrap" style="max-height:46vh"><table class="dbt-t">
          <tbody id="mcpRows"></tbody></table></div>
        <div class="dbt-sec">Add server</div>
        <div class="dbt-add">
          <input id="mcpName" placeholder="name" class="dbt-in">
          <select id="mcpScope" class="dbt-in">
            <option value="user">user</option><option value="project">project (.devin)</option>
            <option value="local">project local (gitignored)</option>
          </select>
          <input id="mcpCmd" placeholder='stdio: npx -y some-server   ·   or https:// URL' class="dbt-in grow">
          <button id="mcpAdd" class="dbt-prune" style="background:var(--bg4);border-color:var(--line2);color:var(--fg)">Add</button>
        </div>
        <div class="dbt-sec">Registry <span class="dbt-note" id="mcpRegNote">modelcontextprotocol.io — Install ▸ picks a scope</span></div>
        <input id="mcpSearch" class="dbt-in" placeholder="search the registry…" aria-label="Search MCP registry">
        <div id="mcpCats" class="mcp-cats"></div>
        <div class="dbt-twrap" style="max-height:240px"><table class="dbt-t"><tbody id="mcpReg"></tbody></table></div>
      </div>`;
    document.body.appendChild(root);
    const hide = () => root.classList.add("hidden");
    $(".dbt-back", root).onclick = hide;
    $(".dbt-x", root).onclick = hide;
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && root && !root.classList.contains("hidden") && !escInInput(e)) hide();
    });
    $("#mcpAdd", root).onclick = addServer;
    $("#mcpRefresh", root).onclick = () => {
      reg = null; catFilter = "";
      Bridge.request("mcpreg.set", { list: [] }, 15000).catch(() => { });
      refresh();
    };
    $("#mcpView", root).onclick = () => {
      view = view === "cards" ? "table" : "cards";
      localStorage.setItem("mcp_view", view);
      $("#mcpView", root).textContent = view === "cards" ? "☰" : "▦";
      renderRows();
    };
    $("#mcpView", root).textContent = view === "cards" ? "☰" : "▦";
    $("#mcpFilter", root).oninput = renderRows;
    $("#mcpIoBtn", root).onclick = () => $("#mcpIo", root).classList.toggle("hidden");
    $("#mcpExp", root).onclick = () => exportScope(false);
    $("#mcpExpClip", root).onclick = () => exportScope(true);
    $("#mcpImp", root).onclick = importJson;
    $("#mcpSearch", root).oninput = () => {
      clearTimeout(regTimer);
      regTimer = setTimeout(() => loadReg($("#mcpSearch", root).value.trim()), 300);
    };
  }

  async function refresh() {
    if (!paths) paths = (await Bridge.request("paths", {}, 8000).catch(() => null)) || {};
    const files = cfgFiles();
    const cwd = focusedCwd();
    $("#mcpSub", root).textContent = cwd ? "user + " + cwd.split("\\").pop() + " scopes" : "user scope only";
    for (const o of $("#mcpScope", root).options) o.disabled = (o.value !== "user" && !cwd);
    for (const o of $("#mcpIoScope", root).options) o.disabled = (o.value !== "user" && !cwd);

    rows = [];
    for (const f of files) {
      const r = await Bridge.request("fs.read", { path: f.path }, 8000).catch(() => null);
      let servers = {};
      try { servers = JSON.parse(r?.text || "{}").mcpServers || {}; } catch { }
      for (const [name, cfg] of Object.entries(servers)) {
        const isHttp = !!cfg.url;
        rows.push({
          name, cfg, scope: f.scope, file: f.path, isHttp,
          target: isHttp ? cfg.url : [cfg.command, ...(cfg.args || [])].join(" "),
          env: cfg.env || {}, disabled: !!cfg.disabled,
          status: "probe", statusTip: "", running: null,
        });
      }
    }
    rows.sort((a, b) =>
      SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) ||
      a.name.localeCompare(b.name));
    renderRows();
    probeAll();          // async — badges stream in
    if (!reg) loadReg("");
  }

  // ---------- rendering ----------

  const visibleRows = () => {
    const q = ($("#mcpFilter", root)?.value || "").toLowerCase();
    return q ? rows.filter(r => (r.name + " " + r.target).toLowerCase().includes(q)) : rows;
  };

  function renderRows() {
    const wrap = $("#mcpWrap", root);
    const list = visibleRows();
    const n = rows.length, off = rows.filter(r => r.disabled).length;
    $("#mcpCount", root).textContent = `— ${n} configured${off ? ` · ${off} disabled` : ""}`;
    if (view === "cards") { renderCards(wrap, list); return; }
    wrap.innerHTML = `<table class="dbt-t"><tbody id="mcpRows"></tbody></table>`;
    const tb = $("#mcpRows", root);
    if (!list.length) { tb.innerHTML = '<tr><td colspan="5" class="dim" style="text-align:center">no MCP servers configured</td></tr>'; return; }

    let lastScope = null;
    for (const r of list) {
      if (r.scope !== lastScope) {
        lastScope = r.scope;
        const hr = el("tr", "mem-sec");
        const hc = el("td", "", `${r.scope} — ${r.file}`);
        hc.colSpan = 5;
        const op = el("button", "dbt-badge mcp-open", "open file");
        op.title = "Open in notepad";
        op.onclick = e => {
          e.stopPropagation();
          Bridge.request("shell.exec", { cmd: `start "" notepad "${r.file}"`, timeoutMs: 4000 }).catch(() => { });
        };
        hc.appendChild(op); hr.appendChild(hc); tb.appendChild(hr);
      }
      tb.appendChild(mainRow(r));
      if (expanded.has(rowKey(r))) tb.appendChild(detailRow(r));
    }
  }

  function mainRow(r) {
    const key = rowKey(r);
    const tr = el("tr"); if (r.disabled) tr.className = "mcp-off";

    const nameTd = el("td", "t");
    const cg = el("i", "mem-cg" + (expanded.has(key) ? "" : " rot"));
    cg.textContent = "▾";
    cg.onclick = e => { e.stopPropagation(); expanded.has(key) ? expanded.delete(key) : expanded.add(key); renderRows(); };
    nameTd.appendChild(cg);
    nameTd.appendChild(document.createTextNode(r.name));
    if (r.running) {
      const run = el("span", "mcp-run", "running");
      run.title = `spawned under ${r.running}`;
      nameTd.appendChild(run);
    }
    tr.appendChild(nameTd);

    const tt = el("td");
    tt.appendChild(el("span", "mcp-chip " + (r.isHttp ? "http" : "stdio"), r.isHttp ? "http" : "stdio"));
    tr.appendChild(tt);

    const tgt = el("td", "mcp-tgt", r.target || "—");
    tgt.title = r.target || ""; tr.appendChild(tgt);

    const st = el("td", "mcp-status");
    r._st = st;
    st.appendChild(statusBadge(r));
    tr.appendChild(st);

    const swTd = el("td", "r");
    const sw = el("input", "mcp-sw"); sw.type = "checkbox"; sw.checked = !r.disabled;
    sw.title = r.disabled ? "disabled — click to enable" : "enabled — click to disable";
    sw.onchange = () => setDisabled(r, !sw.checked);
    swTd.appendChild(sw); tr.appendChild(swTd);
    return tr;
  }

  function renderCards(wrap, list) {
    wrap.innerHTML = "";
    const grid = el("div", "mcp-cards");
    if (!list.length) { grid.innerHTML = '<div class="dim" style="padding:18px;text-align:center">no MCP servers configured</div>'; wrap.appendChild(grid); return; }
    for (const r of list) {
      const key = rowKey(r);
      const card = el("div", "mcp-card" + (r.disabled ? " mcp-off" : ""));
      const head = el("div", "mcp-ch");
      const cg = el("i", "mem-cg" + (expanded.has(key) ? "" : " rot"));
      cg.textContent = "▾";
      cg.onclick = () => { expanded.has(key) ? expanded.delete(key) : expanded.add(key); renderRows(); };
      head.appendChild(cg);
      const nm = el("span", "mcp-cn", r.name); head.appendChild(nm);
      if (r.running) { const run = el("span", "mcp-run", "running"); run.title = `spawned under ${r.running}`; head.appendChild(run); }
      const sw = el("input", "mcp-sw"); sw.type = "checkbox"; sw.checked = !r.disabled;
      sw.title = r.disabled ? "disabled" : "enabled"; sw.onchange = () => setDisabled(r, !sw.checked);
      head.appendChild(sw);
      card.appendChild(head);
      const meta = el("div", "mcp-cm");
      meta.appendChild(el("span", "mcp-chip " + (r.isHttp ? "http" : "stdio"), r.isHttp ? "http" : "stdio"));
      meta.appendChild(el("span", "dim", r.scope));
      meta.appendChild(statusBadge(r));
      card.appendChild(meta);
      const tg = el("div", "mcp-ct", r.target || "—"); tg.title = r.target || ""; card.appendChild(tg);
      if (expanded.has(key)) {
        const d = el("div", "mcp-cd");
        d.appendChild(detailBox(r));
        card.appendChild(d);
      }
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
  }

  function statusBadge(r) {
    const map = {
      probe: ["…", "dim", "checking…"],
      ok: ["●", "ok", "reachable"],
      missing: ["●", "err", "command not found"],
      unreachable: ["●", "err", "URL unreachable"],
      unknown: ["●", "dim", "not checked"],
    };
    const [dot, cls, tip] = map[r.status] || map.unknown;
    const b = el("span", "mcp-badge " + cls, dot + " " + (cls === "dim" ? "…" : r.status === "ok" ? "ok" : r.status));
    b.title = r.statusTip || tip;
    return b;
  }

  // ---------- detail: view ↔ edit ----------

  function detailRow(r) {
    const tr = el("tr", "mcp-det");
    const td = el("td"); td.colSpan = 5;
    td.appendChild(detailBox(r));
    tr.appendChild(td);
    return tr;
  }

  function detailBox(r) {
    if (editing === rowKey(r)) return editForm(r);
    const box = el("div", "mcp-detbox");
    const mk = (label, val, mono) => {
      const d = el("div", "mcp-kv");
      d.append(el("span", "mcp-k", label), el("span", "mcp-v" + (mono ? " mono" : ""), val ?? "—"));
      return d;
    };
    box.appendChild(mk("transport", r.isHttp ? "http" : "stdio"));
    box.appendChild(mk(r.isHttp ? "url" : "command", r.isHttp ? r.cfg.url : r.cfg.command, true));
    if (!r.isHttp && (r.cfg.args || []).length)
      box.appendChild(mk("args", (r.cfg.args || []).join(" "), true));
    if (r.cfg.cwd) box.appendChild(mk("cwd", r.cfg.cwd, true));
    if (r.cfg.headers) box.appendChild(mk("headers", JSON.stringify(r.cfg.headers), true));
    if (r.disabled) box.appendChild(mk("state", "disabled — new sessions won't start it"));

    const envKeys = Object.keys(r.env);
    if (envKeys.length) {
      const e = el("div", "mcp-kv mcp-envwrap");
      e.appendChild(el("span", "mcp-k", "env"));
      const t = el("table", "mcp-env");
      for (const k of envKeys) {
        const er = el("tr");
        er.append(el("td", "mcp-k mono", k), el("td", "mcp-v mono", r.env[k]));
        t.appendChild(er);
      }
      e.appendChild(t); box.appendChild(e);
    }

    const fp = el("div", "mcp-kv");
    fp.appendChild(el("span", "mcp-k", "file"));
    fp.appendChild(el("span", "mcp-v mono", r.file));
    const cp = el("button", "dbt-badge mcp-open", "copy");
    cp.onclick = () => { navigator.clipboard?.writeText(r.file); toast("path copied"); };
    fp.appendChild(cp);
    box.appendChild(fp);

    const actions = el("div", "mcp-detactions");
    const ed = el("button", "dbt-badge mcp-open", "edit");
    ed.onclick = () => { editing = rowKey(r); renderRows(); };
    actions.appendChild(ed);

    const otherScopes = SCOPE_ORDER.filter(s => s !== r.scope);
    const mv = el("button", "dbt-badge mcp-open", "move / copy ▸");
    mv.onclick = e => {
      const opts = [];
      for (const s of otherScopes) {
        if (!focusedCwd() && s !== "user") continue;
        opts.push({ label: `move → ${s}`, onClick: () => moveScope(r, s, false) });
        opts.push({ label: `copy → ${s}`, onClick: () => moveScope(r, s, true) });
      }
      if (!opts.length) opts.push({ label: "no project cwd — only user scope", onClick: () => { } });
      Popup.show(mv, opts);
    };
    actions.appendChild(mv);

    if (!r.isHttp) {
      const tst = el("button", "dbt-badge mcp-open", "test spawn");
      tst.onclick = () => testSpawn(r, tst);
      actions.appendChild(tst);
    }

    const rm = el("button", "dbt-badge mcp-rm", "remove server");
    rm.onclick = () => {
      if (rm.dataset.armed) { removeServer(r); return; }
      rm.dataset.armed = "1"; rm.textContent = "confirm remove?"; rm.classList.add("armed");
      setTimeout(() => { rm.dataset.armed = ""; rm.textContent = "remove server"; rm.classList.remove("armed"); }, 3000);
    };
    actions.appendChild(rm);
    box.appendChild(actions);
    return box;
  }

  // ---------- edit form ----------

  function editForm(r) {
    const box = el("div", "mcp-detbox mcp-edit");
    const mkField = (label, input) => {
      const d = el("div", "mcp-kv");
      d.append(el("span", "mcp-k", label), input);
      return d;
    };
    const inName = el("input", "dbt-in mcp-ef"); inName.value = r.name;
    const inCmd = el("input", "dbt-in mcp-ef grow");
    inCmd.value = r.isHttp ? r.cfg.url : r.cfg.command;
    inCmd.placeholder = r.isHttp ? "https://…" : "command path or name";
    const inArgs = el("input", "dbt-in mcp-ef grow");
    if (!r.isHttp) { inArgs.value = (r.cfg.args || []).map(a => /\s/.test(a) ? `"${a}"` : a).join(" "); inArgs.placeholder = "args (space-separated, quote paths with spaces)"; }
    const inDis = el("input", "mcp-sw"); inDis.type = "checkbox"; inDis.checked = !r.disabled;
    inDis.title = "enabled";

    box.appendChild(mkField("name", inName));
    box.appendChild(mkField(r.isHttp ? "url" : "command", inCmd));
    if (!r.isHttp) box.appendChild(mkField("args", inArgs));
    const disWrap = el("div", "mcp-kv");
    disWrap.append(el("span", "mcp-k", "enabled"), inDis);
    box.appendChild(disWrap);

    // env editor — key/value rows + add
    const envBox = el("div", "mcp-kv mcp-envwrap");
    envBox.appendChild(el("span", "mcp-k", "env"));
    const envRows = el("div", "mcp-envrows");
    const addEnvRow = (k = "", v = "") => {
      const line = el("div", "mcp-envline");
      const ki = el("input", "dbt-in mcp-ek"); ki.value = k; ki.placeholder = "KEY";
      const vi = el("input", "dbt-in mcp-ev"); vi.value = v; vi.placeholder = "value";
      const x = el("button", "dbt-badge mcp-open", "×"); x.title = "remove";
      x.onclick = () => line.remove();
      line.append(ki, vi, x); envRows.appendChild(line);
    };
    for (const k of Object.keys(r.env)) addEnvRow(k, r.env[k]);
    addEnvRow();
    envBox.appendChild(envRows); box.appendChild(envBox);

    const actions = el("div", "mcp-detactions");
    const save = el("button", "dbt-badge mcp-save", "save");
    save.onclick = async () => {
      const newName = inName.value.trim();
      if (!newName) return toast("name required", true);
      const entry = { ...r.cfg };                    // preserve unknown fields
      if (r.isHttp) { entry.url = inCmd.value.trim(); delete entry.command; delete entry.args; }
      else {
        entry.command = inCmd.value.trim();
        entry.args = splitArgs(inArgs.value);
      }
      const env = {};
      for (const line of envRows.querySelectorAll(".mcp-envline")) {
        const k = line.querySelector(".mcp-ek").value.trim();
        const v = line.querySelector(".mcp-ev").value;
        if (k) env[k] = v;
      }
      if (Object.keys(env).length) entry.env = env; else delete entry.env;
      if (!inDis.checked) entry.disabled = true; else delete entry.disabled;
      const res = await writeEntry(r.file, newName, entry);
      if (res?.err) return toast("mcp.write: " + res.err, true);
      if (newName !== r.name) await writeEntry(r.file, r.name, null);
      editing = null;
      toast(`Saved "${newName}"`);
      refresh();
    };
    const cancel = el("button", "dbt-badge mcp-open", "cancel");
    cancel.onclick = () => { editing = null; renderRows(); };
    actions.append(save, cancel);
    box.appendChild(actions);
    return box;
  }

  const splitArgs = s => (s.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [])
    .map(p => p.replace(/^["']|["']$/g, "")).filter(Boolean);

  // ---------- health probes + running detection ----------

  async function probeAll() {
    const probes = rows.map(async r => {
      if (r.isHttp) {
        const res = await Bridge.request("http.get", { url: r.cfg.url }, 20000).catch(() => null);
        const st = res?.result?.status ?? 0;
        r.status = st > 0 ? "ok" : "unreachable";
        r.statusTip = st > 0 ? `HTTP ${st}` : (res?.result?.body || "unreachable").slice(0, 160);
      } else {
        const cmd = (r.cfg.command || "").trim();
        if (!cmd) { r.status = "missing"; r.statusTip = "no command"; }
        else if (/[:\\\/]/.test(cmd)) {
          const res = await Bridge.request("fs.exists", { path: cmd }, 8000).catch(() => null);
          r.status = res?.exists ? "ok" : "missing";
          r.statusTip = res?.exists ? cmd : "not found: " + cmd;
        } else {
          const res = await Bridge.request("shell.exec",
            { cmd: `where.exe ${cmd}`, timeoutMs: 8000 }).catch(() => null);
          const rr = res?.result;
          r.status = rr && rr.code === 0 ? "ok" : "missing";
          r.statusTip = rr && rr.code === 0
            ? "resolves to " + (rr.stdout || "").split(/\r?\n/)[0].trim()
            : (rr?.stderr || "not found").slice(0, 160);
        }
      }
      if (r._st?.isConnected) { r._st.innerHTML = ""; r._st.appendChild(statusBadge(r)); }
    });
    await Promise.allSettled(probes);
    const rp = await Bridge.request("sys.procs", {}, 15000).catch(() => null);
    const agentKids = (rp?.roots || []).filter(ro => ro.paneId)
      .flatMap(ro => (ro.kids || []).map(k => ({ k, pane: ro.paneId })));
    for (const r of rows) {
      const sig = signature(r);
      if (!sig) continue;
      const hit = agentKids.find(({ k }) =>
        (k.cmdline || "").toLowerCase().replace(/\\/g, "/").includes(sig));
      if (hit) r.running = paneTitle(hit.pane);
    }
    if (root && !root.classList.contains("hidden")) renderRows();
  }

  // a distinctive lowercase fragment of this server's command line —
  // last two path segments of the longest arg (full paths vary by host
  // layout; the tail is what actually appears in spawned cmdlines)
  function signature(r) {
    if (r.isHttp) { try { return new URL(r.cfg.url).hostname.toLowerCase(); } catch { return null; } }
    const cands = (r.cfg.args || []).map(a => String(a)).filter(a => a.length > 5);
    cands.sort((a, b) => b.length - a.length);
    const best = cands[0] || r.cfg.command || "";
    const segs = best.replace(/\\/g, "/").split("/").filter(Boolean);
    const tail = segs.length > 1 ? segs.slice(-2).join("/") : (segs[0] || "");
    return tail.toLowerCase() || null;
  }

  // ---------- test spawn: real MCP initialize handshake via stdin pipe ----------

  async function testSpawn(r, btn) {
    const cmd = (r.cfg.command || "").trim();
    if (!cmd) return toast("no command", true);
    btn.textContent = "testing…";
    const init = `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"notanide","version":"1"}}}`;
    const args = (r.cfg.args || []).map(a => /\s/.test(a) ? `"${a}"` : a).join(" ");
    const c = /[:\\\/]/.test(cmd) ? `"${cmd}"` : cmd;
    const full = `echo ${init} | ${c} ${args}`;
    const res = await Bridge.request("shell.exec", { cmd: full, timeoutMs: 15000 }).catch(e => ({ err: String(e) }));
    btn.textContent = "test spawn";
    const out = (res?.result?.stdout || "") + (res?.result?.stderr || "");
    const ok = /"result"|"protocolVersion"|serverInfo/i.test(out);
    if (res?.result?.timedOut) ok || toast(`"${r.name}" — timed out (may still be alive, read-only spawn)`, true);
    else if (ok) toast(`"${r.name}" answered the MCP handshake ✓`);
    else toast(`"${r.name}" exit ${res?.result?.code ?? "?"} — ${(out || "no output").slice(0, 140)}`, true);
    // surface raw output inside the detail box for inspection
    const host = btn.closest(".mcp-detbox") || root;
    let pre = host.querySelector(".mcp-test-out");
    if (!pre) { pre = el("pre", "mcp-test-out"); host.appendChild(pre); }
    pre.textContent = `$ ${r.name}\n` + (out || "(no output)").slice(0, 3000) +
      `\nexit ${res?.result?.code ?? "?"}${res?.result?.timedOut ? " · timed out" : ""}`;
  }

  // ---------- writes (always full-object merge — mcp.write replaces whole entries) ----------

  async function writeEntry(file, name, entryOrNull) {
    return await Bridge.request("mcp.write",
      { path: file, servers: { [name]: entryOrNull } }, 15000).catch(e => ({ err: String(e) }));
  }

  async function setDisabled(r, dis) {
    const entry = { ...r.cfg };
    if (dis) entry.disabled = true; else delete entry.disabled;
    const res = await writeEntry(r.file, r.name, entry);
    if (res?.err) return toast("mcp.write: " + res.err, true);
    toast(`${dis ? "Disabled" : "Enabled"} "${r.name}"`);
    refresh();
  }

  async function moveScope(r, target, copy) {
    const file = cfgFiles().find(f => f.scope === target)?.path;
    if (!file) return toast("no project session focused", true);
    if (rows.some(x => x.scope === target && x.name === r.name))
      return toast(`"${r.name}" already in ${target}`, true);
    const w = await writeEntry(file, r.name, { ...r.cfg });
    if (w?.err) return toast("mcp.write: " + w.err, true);
    if (!copy) {
      const d = await writeEntry(r.file, r.name, null);
      if (d?.err) return toast("moved out but source delete failed: " + d.err, true);
    }
    toast(`${copy ? "Copied" : "Moved"} "${r.name}" → ${target}`);
    refresh();
  }

  async function removeServer(r) {
    const res = await writeEntry(r.file, r.name, null);
    if (res?.err) return toast("mcp.write: " + res.err, true);
    expanded.delete(rowKey(r)); if (editing === rowKey(r)) editing = null;
    toast(`Removed "${r.name}"`);
    refresh();
  }

  function parseCmd(s) {
    s = s.trim();
    if (/^https?:\/\//.test(s)) return { url: s };
    const parts = splitArgs(s);
    return { command: parts[0] || "", args: parts.slice(1) };
  }

  async function addServer() {
    const name = $("#mcpName", root).value.trim();
    const cmd = $("#mcpCmd", root).value.trim();
    const scope = $("#mcpScope", root).value;
    if (!name || !cmd) return toast("name + command/url required", true);
    const dup = rows.find(r => r.name === name);
    if (dup) return toast(`"${name}" already configured (${dup.scope})`, true);
    const file = cfgFiles().find(f => f.scope === scope)?.path;
    if (!file) return toast("no project session focused — pick user scope", true);
    const r = await writeEntry(file, name, parseCmd(cmd));
    if (r?.err) return toast("mcp.write: " + r.err, true);
    toast(`Added MCP server "${name}" (${scope}) — new sessions pick it up`);
    $("#mcpName", root).value = ""; $("#mcpCmd", root).value = "";
    refresh();
  }

  async function installServer(sv, scope, btn) {
    const file = cfgFiles().find(f => f.scope === scope)?.path;
    if (!file) return toast("no project session focused — pick user scope", true);
    if (rows.some(r => r.name === sv.short && r.scope === scope))
      return toast(`"${sv.short}" already in ${scope}`, true);
    btn && (btn.textContent = "…");
    const r = await writeEntry(file, sv.short, sv.entry);
    if (r?.err) return toast("mcp.write: " + r.err, true);
    toast(`Installed "${sv.short}" (${scope}) — new sessions pick it up`);
    refresh();
  }

  // ---------- import / export ----------

  function scopeServers(scope) {
    const out = {};
    for (const r of rows) if (r.scope === scope) out[r.name] = r.cfg;
    return out;
  }

  async function exportScope(toClip) {
    const scope = $("#mcpIoScope", root).value;
    const json = JSON.stringify({ mcpServers: scopeServers(scope) }, null, 2);
    if (toClip) { await navigator.clipboard?.writeText(json); toast(`${scope} scope → clipboard (${Object.keys(scopeServers(scope)).length} servers)`); }
    else { $("#mcpIoText", root).value = json; toast(`${scope} scope exported`); }
  }

  async function importJson() {
    const txt = $("#mcpIoText", root).value.trim();
    const scope = $("#mcpIoScope", root).value;
    const file = cfgFiles().find(f => f.scope === scope)?.path;
    if (!file) return toast("no project session focused — pick user scope", true);
    let parsed;
    try { parsed = JSON.parse(txt); } catch { return toast("invalid JSON", true); }
    const servers = parsed.mcpServers || parsed;
    const names = Object.keys(servers).filter(k => servers[k] && typeof servers[k] === "object");
    if (!names.length) return toast("no server entries found", true);
    let added = 0, skipped = 0;
    for (const n of names) {
      if (rows.some(r => r.scope === scope && r.name === n)) { skipped++; continue; }
      const r = await writeEntry(file, n, servers[n]);
      if (r?.err) return toast("mcp.write: " + r.err, true);
      added++;
    }
    toast(`Imported ${added} → ${scope}${skipped ? ` · skipped ${skipped} existing` : ""}`);
    $("#mcpIoText", root).value = "";
    refresh();
  }

  // ---------- registry ----------

  // The registry API has no category/tags field — classify client-side by
  // keyword match over name+title+description (first match wins).
  const CATS = [
    ["sec", /(secur|auth|oauth|vault|secret|vuln|pentest|password|identity)/i],
    ["ux", /(figma|tailwind|storybook|wireframe|mockup|design system|component librar|shadcn|\bui\b|\bux\b|\bcss\b|design|sketch|landing page)/i],
    ["legal", /(legal|\blaw\b|\blaws\b|complian|gdpr|contract|regulat|patent|dmca|terms of|privacy polic)/i],
    ["news", /(news|\brss\b|feed|press release|headline|article|journalist|media monitor|newsroom)/i],
    ["mktg", /(marketing|\bseo\b|\bsem\b|campaign|\bads\b|advertis|brand|content market|growth hack|outreach|lead gen|copywrit|landing)/i],
    ["obser", /(monitor|observab|metric|grafana|prometheus|sentry|datadog|tracing|opentelemetry|uptime|incident|alert|\blogs\b|new relic|elastic|kibana)/i],
    ["voice", /(voice|speech|\btts\b|\bstt\b|transcri|podcast|elevenlabs|whisper|audiobook|dictat)/i],
    ["docs", /(documentation|\bdocs\b|knowledge|wiki|arxiv|paper|scholar|citation|manual|reference|\brfc\b|read.?me|research|handbook)/i],
    ["money", /(pay|stripe|crypto|bank|trad|market|stock|invoice|financ|account|bill|commerce|shop|sales|\bads?\b)/i],
    ["geo", /(map|geo|location|weather|places|route|travel)/i],
    ["comms", /(slack|discord|telegram|email|gmail|mail|teams|whatsapp|messag|chat|sms|notif)/i],
    ["work", /(notion|todo|calendar|notes|obsidian|trello|asana|docs|drive|task|project|wiki|confluence|crm)/i],
    ["cloud", /(aws|azure|gcp|kubernetes|k8s|docker|terraform|cloud|deploy|serverless|vercel|infra)/i],
    ["files", /(file|folder|s3|storage|backup|pdf|image|video|audio|media|photo)/i],
    ["data", /(sql|database|postgres|mysql|sqlite|mongo|redis|supabase|clickhouse|snowflake|bigquery|analytic|etl|csv|excel|sheet|\bdb\b|data)/i],
    ["dev", /(git|github|gitlab|jira|linear|code|ide|repo|npm|debug|test|lint|issue|review|build)/i],
    ["web", /(browser|playwright|puppeteer|chrome|scrap|crawl|fetch|url|html|seo|serp|search|web)/i],
    ["ai", /(llm|inference|embedding|vector|\brag\b|prompt|huggingface|openai|anthropic|claude|\bgpt\b|generat|\bml\b|machine learning|text.to|diffusion|multimodal|copilot|\bai\b)/i],
  ];
  const catOf = s => {
    const hay = (s.name + " " + s.title + " " + s.desc).toLowerCase();
    for (const [c, re] of CATS) if (re.test(hay)) return c;
    return "misc";
  };
  let catFilter = "";

  // registry snapshot cache — a full crawl walks ~hundreds of paged
  // requests (the API serves every published version), so persist the
  // deduped/latest-only list in SQLite; the remote sees a crawl ≤1/week.
  async function regRead() {
    const r = await Bridge.request("mcpreg.get", {}, 20000).catch(() => null);
    if (!r || !Array.isArray(r.rows) || !r.rows.length) return null;
    for (const s of r.rows) {
      try { s.entry = JSON.parse(s.entry || "{}"); } catch { s.entry = null; }
      s.short = s.name.split("/").pop().replace(/[^a-z0-9-]/gi, "-").toLowerCase();
      s.cat = catOf(s);   // stored cat is a write-time snapshot — recompute so
    }                     // CATS edits apply to the cache without a recrawl
    return { at: (r.at || 0) * 1000, list: r.rows };
  }
  function regWrite(list) {
    const lite = list.map(s => ({
      name: s.name, title: s.title, desc: s.desc, ver: s.ver,
      isHttp: s.isHttp, entry: s.entry || {}, cat: s.cat,
    }));
    Bridge.request("mcpreg.set", { list: lite }, 30000).catch(() => { });
  }

  async function loadReg(q) {
    const gen = ++regGen;   // stale fetches/searches abort at next check
    const tb = $("#mcpReg", root);
    if (!q && reg) {        // search cleared — restore the cached list
      renderReg(reg, "");
      return;
    }
    if (!q && !reg) {
      const c = await regRead();
      if (c && Date.now() - c.at < 7 * 864e5 && Array.isArray(c.list) && c.list.length) {
        reg = c.list;
        const days = (Date.now() - c.at) / 864e5;
        const h = days >= 1 ? Math.round(days) + "d" : Math.round(days * 24) + "h";
        $("#mcpRegNote", root).textContent =
          `modelcontextprotocol.io — ${reg.length} loaded (cached ${h} ago) — Install ▸ picks a scope`;
        if (gen === regGen) renderReg(reg, q);
        return;
      }
    }
    tb.innerHTML = '<tr><td><div class="shimmer-block"></div><div class="shimmer-block" style="width:78%"></div><div class="shimmer-block" style="width:56%"></div></td></tr>';
    const base = "https://registry.modelcontextprotocol.io/v0/servers?limit=100" +
      (q ? "&search=" + encodeURIComponent(q) : "");
    const seen = new Set();
    const list = [];
    const ingest = body => {
      try {
        const j = JSON.parse(body || "{}");
        for (const s of j.servers || []) {
          // registry rows are per-version — keep only the latest of each name
          const m = s._meta?.["io.modelcontextprotocol.registry/official"];
          if (m && (m.isLatest === false || (m.status && m.status !== "active"))) continue;
          const sv = s.server || s;
          const name = sv.name || "";
          if (!name || seen.has(name)) continue;
          seen.add(name);
          const remote = (sv.remotes || [])[0];
          const pkg = (sv.packages || [])[0];
          const entry = remote?.url ? { url: remote.url }
            : pkg?.identifier ? { command: "npx", args: ["-y", pkg.identifier] } : null;
          list.push({
            name, short: name.split("/").pop().replace(/[^a-z0-9-]/gi, "-").toLowerCase(),
            title: sv.title || "", desc: sv.description || "", ver: sv.version || "",
            isHttp: !!remote?.url, entry, cat: catOf({
              name, title: sv.title || "", desc: sv.description || ""
            }),
          });
        }
        return j.metadata?.next_cursor || j.metadata?.nextCursor || "";
      } catch { return ""; }
    };
    // follow the cursor chain — versioned rows mean sparse uniques per page,
    // so allow many pages; progressive render keeps it feeling fast
    let url = base;
    for (let pg = 0; pg < 2000 && url && gen === regGen; pg++) {
      let r = null;
      for (let attempt = 0; attempt < 3 && !r?.result?.body; attempt++) {
        if (attempt) await new Promise(res => setTimeout(res, 1500 * attempt));
        r = await Bridge.request("http.get", { url }, 30000).catch(() => null);
      }
      if (!r?.result?.body) { window._regStall = { pg, url }; break; }
      window._regPage = pg;
      const cur = ingest(r.result.body);
      $("#mcpRegNote", root).textContent =
        `modelcontextprotocol.io — ${list.length} loaded — Install ▸ picks a scope`;
      if (pg % 20 === 0) renderReg(list, q);   // progressive render while paging
      url = cur ? base + "&cursor=" + encodeURIComponent(cur) : "";
    }
    if (gen !== regGen) return;
    renderReg(list, q);
    if (!q) {
      reg = list;
      if (!url) regWrite(list);   // chain ended naturally — cache it
    }
  }

  function renderReg(list, q) {
    const tb = $("#mcpReg", root);
    if (!list || !list.length) {
      tb.innerHTML = '<tr><td class="dim">' + (q ? `no matches for "${q}"` : "registry unavailable") + '</td></tr>';
      $("#mcpCats", root).innerHTML = "";
      return;
    }
    // category filter chips with counts
    const counts = {};
    for (const s of list) counts[s.cat] = (counts[s.cat] || 0) + 1;
    const cats = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const cb = $("#mcpCats", root);
    cb.innerHTML = "";
    const chip = (label, val) => {
      const b = el("button", "mcp-cat" + (catFilter === val ? " on" : ""), label);
      b.onclick = () => { catFilter = catFilter === val ? "" : val; renderReg(list, q); };
      cb.appendChild(b);
    };
    chip("all " + list.length, "");
    for (const [c, n] of cats) chip(c + " " + n, c);
    const shown = catFilter ? list.filter(s => s.cat === catFilter) : list;
    tb.innerHTML = "";
    for (const s of shown) {
      const tr = el("tr");
      const nm = el("td", "t", s.title || s.name);
      nm.title = s.name;
      const de = el("td", "mcp-desc", s.desc);
      de.title = s.desc;
      const tp = el("td"); tp.appendChild(el("span", "mcp-chip " + (s.isHttp ? "http" : "stdio"), s.isHttp ? "http" : "stdio"));
      const cc = el("td", "mcp-cc", s.cat);
      tr.append(nm, de, tp, cc, el("td", "dim", s.ver));
      const itd = el("td", "r");
      if (s.entry) {
        const ib = el("button", "dbt-badge mcp-open", "Install ▸");
        ib.onclick = () => {
          const opts = [{ label: "user", onClick: () => installServer(s, "user", ib) }];
          if (focusedCwd()) opts.push(
            { label: "project (.devin)", onClick: () => installServer(s, "project", ib) },
            { label: "project local", onClick: () => installServer(s, "local", ib) });
          Popup.show(ib, opts);
        };
        itd.appendChild(ib);
      }
      tr.appendChild(itd);
      tb.appendChild(tr);
    }
    if (catFilter) {
      const tr = el("tr");
      tr.appendChild(el("td", "dim", `showing ${shown.length} of ${list.length}`));
      tb.appendChild(tr);
    }
  }

  return { open };
})();
