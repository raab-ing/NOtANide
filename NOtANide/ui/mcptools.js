// mcptools.js — MCP provider for the Library hub. Two subtabs:
//   Configured — servers from user/project/local mcp_config scopes with live
//     health probes, running-on-pane detection, edit/move/test/remove in the
//     detail drawer, import/export JSON, add-server.
//   Registry — modelcontextprotocol.io discovery: icon cards, category +
//     transport chips, repo/homepage links, og:image banner in the drawer,
//     Install ▸ scope. Crawl persists to the notanide.db registry_cache.
// All writes go through mcp.write which REPLACES whole entries — always
// read-modify-write {...cfg} spreads or unknown fields are lost.
"use strict";

const McpTools = (() => {
  let paths, rows = [], reg = null, regQ = "", regTimer = null, regGen = 0;
  let agentServers = null, agentTbody = null;
  const SCOPE_ORDER = ["user", "project", "local"];

  const focusedCwd = () => {
    const s = App.panes[App.focused || Object.keys(App.panes)[0]];
    return s?.cwd || "";
  };
  const paneTitle = paneId => {
    const s = App.panes[paneId];
    return s ? (s.title || s.sessionId || paneId) : paneId;
  };
  const cfgFiles = () => {
    const cwd = focusedCwd();
    const files = [{ scope: "user", path: paths.devinData + "\\mcp_config.json" }];
    if (cwd) files.push(
      { scope: "project", path: cwd + "\\.devin\\mcp_config.json" },
      { scope: "local", path: cwd + "\\.devin\\mcp_config.local.json" });
    return files;
  };

  // ---------- configured scan ----------

  async function cfgScan() {
    if (!paths) paths = (await Bridge.request("paths", {}, 8000).catch(() => null)) || {};
    rows = [];
    for (const f of cfgFiles()) {
      const r = await Bridge.request("fs.read", { path: f.path }, 8000).catch(() => null);
      let servers = {};
      try { servers = JSON.parse(r?.text || "{}").mcpServers || {}; } catch { }
      for (const [name, cfg] of Object.entries(servers)) {
        const isHttp = !!cfg.url;
        rows.push({
          kind: "cfg", name, cfg, scope: f.scope, file: f.path, isHttp,
          target: isHttp ? cfg.url : [cfg.command, ...(cfg.args || [])].join(" "),
          env: cfg.env || {}, disabled: !!cfg.disabled,
          status: "probe", statusTip: "", running: null,
          facets: { scope: f.scope, tx: isHttp ? "http" : "stdio" },
        });
      }
    }
    rows.sort((a, b) =>
      SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope) ||
      a.name.localeCompare(b.name));
    probeAll();
    refreshAgent();
    return rows;
  }

  // ---------- agent-side live view (wire: _cognition.ai/mcp/*) ----------

  async function refreshAgent() {
    const s = App.panes[App.focused];
    if (!(s?.sessionId && s.conn?.alive)) { agentServers = null; Library.refresh(); return; }
    try {
      const r = await s.conn.call("_cognition.ai/mcp/listServers", { sessionId: s.sessionId }, 15000);
      agentServers = { servers: r?.servers || [], sess: s };
    } catch { agentServers = { err: true, sess: s }; }
    if (Library.isOpen()) Library.refresh();
  }
  window.McpAgentRefresh = () => { if (Library.isOpen()) refreshAgent(); };

  function agentDom() {
    const box = el("div", "lib-agentsec");
    const s = App.panes[App.focused];
    if (!(s?.sessionId && s.conn?.alive)) return null;
    box.appendChild(el("div", "lib-asec-h",
      `this agent — live view (${s.title || "focused session"})`));
    if (agentServers === null) { box.appendChild(el("div", "dim", "loading…")); return box; }
    if (agentServers.err) { box.appendChild(el("div", "dim", "agent view unavailable")); return box; }
    if (!agentServers.servers.length) { box.appendChild(el("div", "dim", "no servers configured on this agent")); return box; }
    const ST = { connected: "●", auth_required: "◐", error: "●", not_started: "○", starting: "◐" };
    for (const sv of agentServers.servers) {
      const row = el("div", "lib-arow");
      const st = sv.connectionStatus || "not_started";
      const dot = el("span", "mcp-dot " + (st === "connected" ? "up" : st === "error" || st === "auth_required" ? "dn" : "dim"), ST[st] || "○");
      dot.title = sv.error || st;
      row.appendChild(dot);
      row.appendChild(el("span", "lib-an", sv.serverId));
      row.appendChild(el("span", "dim", (sv.transport || "") + (sv.pluginKey ? " · plugin" : "")));
      const tog = el("button", "stp-b", sv.disabled ? "Enable" : "Disable");
      tog.onclick = async () => {
        tog.disabled = true;
        try {
          await agentServers.sess.conn.call("_cognition.ai/mcp/toggleServer",
            { sessionId: agentServers.sess.sessionId, serverId: sv.serverId, disabled: !sv.disabled });
          refreshAgent();
        } catch (e) { toast("toggle: " + (e.message || e), true); tog.disabled = false; }
      };
      row.appendChild(tog);
      if (st === "auth_required" || st === "error") {
        const co = el("button", "stp-b", st === "auth_required" ? "Authorize" : "Reconnect");
        co.onclick = async () => {
          co.disabled = true;
          try {
            await agentServers.sess.conn.call("_cognition.ai/mcp/connectServer",
              { sessionId: agentServers.sess.sessionId, serverId: sv.serverId });
            refreshAgent();
          } catch (e) { toast("connect: " + (e.message || e), true); co.disabled = false; }
        };
        row.appendChild(co);
      }
      box.appendChild(row);
    }
    return box;
  }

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
    if (Library.isOpen()) Library.refresh();
  }

  function signature(r) {
    if (r.isHttp) { try { return new URL(r.cfg.url).hostname.toLowerCase(); } catch { return null; } }
    const cands = (r.cfg.args || []).map(a => String(a)).filter(a => a.length > 5);
    cands.sort((a, b) => b.length - a.length);
    const best = cands[0] || r.cfg.command || "";
    const segs = best.replace(/\\/g, "/").split("/").filter(Boolean);
    const tail = segs.length > 1 ? segs.slice(-2).join("/") : (segs[0] || "");
    return tail.toLowerCase() || null;
  }

  const STATUS_CHIP = {
    probe: { t: "checking…", cls: "dim", tip: "probing" },
    ok: { t: "ok", cls: "ok", tip: "reachable" },
    missing: { t: "missing", cls: "err", tip: "command not found" },
    unreachable: { t: "unreachable", cls: "err", tip: "URL unreachable" },
    unknown: { t: "?", cls: "dim", tip: "not checked" },
  };

  // ---------- writes ----------

  const writeEntry = (file, name, entryOrNull) =>
    Bridge.request("mcp.write", { path: file, servers: { [name]: entryOrNull } }, 15000)
      .catch(e => ({ err: String(e) }));
  const splitArgs = s => (s.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [])
    .map(p => p.replace(/^["']|["']$/g, "")).filter(Boolean);

  async function setDisabled(r, dis) {
    const entry = { ...r.cfg };
    if (dis) entry.disabled = true; else delete entry.disabled;
    const res = await writeEntry(r.file, r.name, entry);
    if (res?.err) return toast("mcp.write: " + res.err, true);
    toast(`${dis ? "Disabled" : "Enabled"} "${r.name}"`);
    Library.reload();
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
    Library.reload();
  }
  async function removeServer(r) {
    const res = await writeEntry(r.file, r.name, null);
    if (res?.err) return toast("mcp.write: " + res.err, true);
    toast(`Removed "${r.name}"`);
    Library.closeDrawer();
    Library.reload();
  }
  function parseCmd(s) {
    s = s.trim();
    if (/^https?:\/\//.test(s)) return { url: s };
    const parts = splitArgs(s);
    return { command: parts[0] || "", args: parts.slice(1) };
  }
  async function installServer(sv, scope, btn) {
    const file = cfgFiles().find(f => f.scope === scope)?.path;
    if (!file) return toast("no project session focused — pick user scope", true);
    if (rows.some(r => r.name === sv.short && r.scope === scope))
      return toast(`"${sv.short}" already in ${scope}`, true);
    btn && (btn.textContent = "…");
    const r = await writeEntry(file, sv.short, sv.entry);
    if (r?.err) { btn && (btn.textContent = "install"); return toast("mcp.write: " + r.err, true); }
    toast(`Installed "${sv.short}" (${scope}) — new sessions pick it up`);
    btn && (btn.textContent = "installed ✓");
  }

  // ---------- configured: item meta + drawer ----------

  const cfgItem = r => {
    const chips = [
      { t: r.scope, cls: "src", tip: r.file },
      { t: r.isHttp ? "http" : "stdio", cls: "tx" },
    ];
    const st = STATUS_CHIP[r.status] || STATUS_CHIP.unknown;
    chips.push({ t: st.t, cls: r.status === "ok" ? "ok" : r.status === "probe" ? "dim" : "err", tip: r.statusTip || st.tip });
    if (r.disabled) chips.push({ t: "disabled", cls: "dim" });
    if (r.running) chips.push({ t: "running", cls: "ok", tip: "spawned under " + r.running });
    return {
      title: r.name, desc: r.target, chips,
      group: r.scope + " — " + r.file,
      search: r.target + " " + r.file,
    };
  };

  function cfgDrawer(r, body, foot) {
    let editing = false;
    const paint = () => {
      body.innerHTML = ""; foot.innerHTML = "";
      if (!editing) {
        body.appendChild(Library.kv("transport", r.isHttp ? "http" : "stdio"));
        body.appendChild(Library.kv(r.isHttp ? "url" : "command",
          r.isHttp ? r.cfg.url : r.cfg.command, true));
        if (!r.isHttp && (r.cfg.args || []).length)
          body.appendChild(Library.kv("args", (r.cfg.args || []).join(" "), true));
        if (r.cfg.cwd) body.appendChild(Library.kv("cwd", r.cfg.cwd, true));
        if (r.cfg.headers) body.appendChild(Library.kv("headers", JSON.stringify(r.cfg.headers), true));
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
          e.appendChild(t); body.appendChild(e);
        }
        const fp = el("div", "mcp-kv");
        fp.appendChild(el("span", "mcp-k", "config file"));
        fp.appendChild(el("span", "mcp-v mono lib-path", r.file));
        const ob = el("button", "dbt-badge mcp-open", "edit");
        ob.onclick = () => Bridge.request("shell.exec",
          { cmd: `start "" notepad "${r.file}"`, timeoutMs: 4000 }).catch(() => { });
        fp.appendChild(ob); body.appendChild(fp);
        if (r.disabled) body.appendChild(el("div", "lib-warn", "disabled — new sessions won't start it"));

        const ed = el("button", "lib-act"); ed.innerHTML = I("edit") + " edit";
        ed.onclick = () => { editing = true; paint(); };
        const tg = el("button", "lib-act", r.disabled ? "enable" : "disable");
        tg.onclick = () => setDisabled(r, !r.disabled);
        const mv = el("button", "lib-act"); mv.innerHTML = "move " + I("chevR");
        mv.onclick = () => {
          const opts = [];
          for (const s of SCOPE_ORDER) {
            if (s === r.scope || (!focusedCwd() && s !== "user")) continue;
            opts.push({ label: `move → ${s}`, onClick: () => moveScope(r, s, false) });
            opts.push({ label: `copy → ${s}`, onClick: () => moveScope(r, s, true) });
          }
          if (!opts.length) opts.push({ label: "no project cwd — only user scope", onClick: () => { } });
          Popup.show(mv, opts);
        };
        foot.append(ed, tg, mv);
        if (!r.isHttp) {
          const tst = el("button", "lib-act", "test spawn");
          tst.onclick = () => testSpawn(r, tst, body);
          foot.appendChild(tst);
        }
        const rm = el("button", "lib-act lib-act-rm", "remove");
        rm.onclick = () => {
          if (rm.dataset.armed) { removeServer(r); return; }
          rm.dataset.armed = "1"; rm.textContent = "confirm?"; rm.classList.add("armed");
          setTimeout(() => { rm.dataset.armed = ""; rm.textContent = "remove"; rm.classList.remove("armed"); }, 3000);
        };
        foot.appendChild(rm);
      } else {
        cfgEdit(r, body, foot, () => { editing = false; paint(); });
      }
    };
    paint();
  }

  function cfgEdit(r, body, foot, done) {
    const mk = (k, input) => { const d = el("div", "mcp-kv"); d.append(el("span", "mcp-k", k), input); return d; };
    const inName = el("input", "dbt-in mcp-ef grow"); inName.value = r.name;
    const inCmd = el("input", "dbt-in mcp-ef grow");
    inCmd.value = r.isHttp ? r.cfg.url : r.cfg.command;
    inCmd.placeholder = r.isHttp ? "https://…" : "command path or name";
    body.appendChild(mk("name", inName));
    body.appendChild(mk(r.isHttp ? "url" : "command", inCmd));
    let inArgs = null;
    if (!r.isHttp) {
      inArgs = el("input", "dbt-in mcp-ef grow");
      inArgs.value = (r.cfg.args || []).map(a => /\s/.test(a) ? `"${a}"` : a).join(" ");
      inArgs.placeholder = "args (space-separated, quote paths)";
      body.appendChild(mk("args", inArgs));
    }
    const envBox = el("div", "mcp-kv mcp-envwrap");
    envBox.appendChild(el("span", "mcp-k", "env"));
    const envRows = el("div", "mcp-envrows");
    const addEnvRow = (k = "", v = "") => {
      const line = el("div", "mcp-envline");
      const ki = el("input", "dbt-in mcp-ek"); ki.value = k; ki.placeholder = "KEY";
      const vi = el("input", "dbt-in mcp-ev"); vi.value = v; vi.placeholder = "value";
      const x = el("button", "dbt-badge mcp-open"); x.innerHTML = I("x"); x.title = "remove";
      x.onclick = () => line.remove();
      line.append(ki, vi, x); envRows.appendChild(line);
    };
    for (const k of Object.keys(r.env)) addEnvRow(k, r.env[k]);
    addEnvRow();
    envBox.appendChild(envRows); body.appendChild(envBox);

    const sv = el("button", "lib-act lib-act-p", "save");
    sv.onclick = async () => {
      const newName = inName.value.trim();
      if (!newName) return toast("name required", true);
      const entry = { ...r.cfg };
      if (r.isHttp) { entry.url = inCmd.value.trim(); delete entry.command; delete entry.args; }
      else { entry.command = inCmd.value.trim(); entry.args = splitArgs(inArgs.value); }
      const env = {};
      for (const line of envRows.querySelectorAll(".mcp-envline")) {
        const k = line.querySelector(".mcp-ek").value.trim();
        const v = line.querySelector(".mcp-ev").value;
        if (k) env[k] = v;
      }
      if (Object.keys(env).length) entry.env = env; else delete entry.env;
      const res = await writeEntry(r.file, newName, entry);
      if (res?.err) return toast("mcp.write: " + res.err, true);
      if (newName !== r.name) await writeEntry(r.file, r.name, null);
      toast(`Saved "${newName}"`);
      Library.reload();
    };
    const cx = el("button", "lib-act", "cancel"); cx.onclick = done;
    foot.append(sv, cx);
  }

  async function testSpawn(r, btn, body) {
    const cmd = (r.cfg.command || "").trim();
    if (!cmd) return toast("no command", true);
    btn.textContent = "testing…";
    const init = `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"notanide","version":"1"}}}`;
    const args = (r.cfg.args || []).map(a => /\s/.test(a) ? `"${a}"` : a).join(" ");
    const c = /[:\\\/]/.test(cmd) ? `"${cmd}"` : cmd;
    const res = await Bridge.request("shell.exec",
      { cmd: `echo ${init} | ${c} ${args}`, timeoutMs: 15000 }).catch(e => ({ err: String(e) }));
    btn.textContent = "test spawn";
    const out = (res?.result?.stdout || "") + (res?.result?.stderr || "");
    const ok = /"result"|"protocolVersion"|serverInfo/i.test(out);
    if (res?.result?.timedOut) toast(`"${r.name}" — timed out (may still be alive, read-only spawn)`, true);
    else if (ok) toast(`"${r.name}" answered the MCP handshake ✓`);
    else toast(`"${r.name}" exit ${res?.result?.code ?? "?"} — ${(out || "no output").slice(0, 140)}`, true);
    let pre = body.querySelector(".mcp-test-out");
    if (!pre) { pre = el("pre", "mcp-test-out"); body.appendChild(pre); }
    pre.textContent = `$ ${r.name}\n` + (out || "(no output)").slice(0, 3000) +
      `\nexit ${res?.result?.code ?? "?"}${res?.result?.timedOut ? " · timed out" : ""}`;
  }

  // ---------- add / import / export (Configured bottom bar) ----------

  function cfgBottom() {
    const box = el("div", "lib-addbar");
    const inN = el("input", "dbt-in"); inN.placeholder = "add server — name";
    const inC = el("input", "dbt-in grow");
    inC.placeholder = "stdio: npx -y some-server   ·   or https:// URL";
    const sc = el("select", "dbt-in");
    for (const s of SCOPE_ORDER) {
      const o = el("option", "", s === "local" ? "project local (gitignored)" : s === "project" ? "project (.devin)" : "user");
      o.value = s; o.disabled = s !== "user" && !focusedCwd();
      sc.appendChild(o);
    }
    const add = el("button", "lib-act", "+ add");
    add.onclick = async () => {
      const name = inN.value.trim(), cmd = inC.value.trim();
      if (!name || !cmd) return toast("name + command/url required", true);
      if (rows.some(r => r.name === name)) return toast(`"${name}" already configured`, true);
      const file = cfgFiles().find(f => f.scope === sc.value)?.path;
      if (!file) return toast("no project session focused — pick user scope", true);
      const r = await writeEntry(file, name, parseCmd(cmd));
      if (r?.err) return toast("mcp.write: " + r.err, true);
      toast(`Added MCP server "${name}" (${sc.value}) — new sessions pick it up`);
      inN.value = ""; inC.value = "";
      Library.reload();
    };
    const io = el("button", "lib-act", "import · export");
    let ioRow = null;
    io.onclick = () => {
      if (ioRow) { ioRow.remove(); ioRow = null; return; }
      ioRow = el("div", "lib-iorow");
      const ta = el("textarea", "lib-ta lib-iota"); ta.spellcheck = false;
      ta.placeholder = '{"mcpServers":{…}} — paste to import, or export into here';
      const isc = el("select", "dbt-in");
      for (const s of SCOPE_ORDER) {
        const o = el("option", "", s); o.value = s;
        o.disabled = s !== "user" && !focusedCwd();
        isc.appendChild(o);
      }
      const imp = el("button", "lib-act", "import → scope");
      const exp = el("button", "lib-act", "export scope → here");
      const exc = el("button", "lib-act", "export → clipboard");
      imp.onclick = () => importJson(isc.value, ta.value);
      exp.onclick = async () => {
        const out = {};
        for (const r of rows) if (r.scope === isc.value) out[r.name] = r.cfg;
        ta.value = JSON.stringify({ mcpServers: out }, null, 2);
        toast(`${isc.value} scope exported`);
      };
      exc.onclick = () => exportScope(isc.value);
      const rr = el("div", "lib-iobtns"); rr.append(isc, imp, exp, exc);
      ioRow.append(ta, rr);
      box.appendChild(ioRow);
    };
    box.append(inN, sc, inC, add, io);
    return box;
  }

  async function exportScope(scope) {
    const out = {};
    for (const r of rows) if (r.scope === scope) out[r.name] = r.cfg;
    const json = JSON.stringify({ mcpServers: out }, null, 2);
    await navigator.clipboard?.writeText(json);
    toast(`${scope} scope → clipboard (${Object.keys(out).length} servers)`);
  }

  async function importJson(scope, txt) {
    const file = cfgFiles().find(f => f.scope === scope)?.path;
    if (!file) return toast("no project session focused", true);
    txt = (txt || "").trim();
    if (!txt) return toast("paste JSON first", true);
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
    Library.reload();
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
  const GENERIC_TAIL = new Set(["mcp", "server", "mcp-server", "stdio", "api"]);
  const shortOf = n => {
    const slug = s => (s || "").replace(/[^a-z0-9-]/gi, "-").toLowerCase();
    const last = slug(n.split("/").pop());
    if (!GENERIC_TAIL.has(last)) return last;
    const org = slug(n.split("/")[0].split(".").pop());
    return org ? org + "-" + last : last;
  };

  async function regRead() {
    const r = await Bridge.request("mcpreg.get", {}, 20000).catch(() => null);
    if (!r || !Array.isArray(r.rows) || !r.rows.length) return null;
    for (const s of r.rows) {
      try { s.entry = JSON.parse(s.entry || "{}"); } catch { s.entry = null; }
      try { s.meta = JSON.parse(s.meta || "{}"); } catch { s.meta = {}; }
      s.short = shortOf(s.name);
      s.cat = catOf(s);
      s.facets = { cat: s.cat, tx: s.isHttp ? "http" : "stdio" };
    }
    return { at: (r.at || 0) * 1000, list: r.rows };
  }
  function regWrite(list) {
    const lite = list.map(s => ({
      name: s.name, title: s.title, desc: s.desc, ver: s.ver,
      isHttp: s.isHttp, entry: s.entry || {}, cat: s.cat,
      meta: JSON.stringify(s.meta || {}),
    }));
    Bridge.request("mcpreg.set", { list: lite }, 30000).catch(() => { });
  }

  let curView = "cfg";
  async function regScan() {
    if (!paths) paths = (await Bridge.request("paths", {}, 8000).catch(() => null)) || {};
    regQ = (document.querySelector("#libQ")?.value || "").trim().toLowerCase();
    if (reg) return regFilter(regQ);
    const c = await regRead();
    if (c && Date.now() - c.at < 7 * 864e5 && c.list.length) {
      reg = c.list;
      regAgeMs = Date.now() - c.at;
      return regFilter(regQ);
    }
    loadReg(regQ);          // crawl — progressive setItems
    return [];              // shimmer stays until first page lands
  }

  let regAgeMs = 0;
  function regFilter(q) {
    const src = reg || [];
    const qq = (q || "").toLowerCase();
    return qq ? src.filter(s =>
      (s.name + " " + s.title + " " + s.desc).toLowerCase().includes(qq)) : src;
  }

  async function loadReg(q) {
    const gen = ++regGen;
    const base = "https://registry.modelcontextprotocol.io/v0/servers?limit=100" +
      (q ? "&search=" + encodeURIComponent(q) : "");
    // the API honors ?search on page 1 but cursor pages can drop it — verify
    // matches client-side too, and cap search crawls instead of paging forever
    const matchQ = s => !q || (s.name + " " + s.title + " " + s.desc).toLowerCase()
      .includes(q.toLowerCase());
    const push = list => { if (gen === regGen && curView === "reg") Library.setItems(list.filter(matchQ), "mcp", "reg"); };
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
          const meta = {
            repo: sv.repository?.url || "",
            site: sv.websiteUrl || "",
            icon: (sv.icons || []).find(i => i.src)?.src || "",
            pub: m?.publishedAt || "",
            pkgs: (sv.packages || []).slice(0, 4).map(p => ({
              type: p.registryType || "", id: p.identifier || "", hint: p.runtimeHint || "" })),
          };
          list.push({
            kind: "reg", name, short: shortOf(name),
            title: sv.title || "", desc: sv.description || "", ver: sv.version || "",
            isHttp: !!remote?.url, entry, meta,
            cat: catOf({ name, title: sv.title || "", desc: sv.description || "" }),
            facets: {},
          });
        }
        for (const s of list) s.facets = { cat: s.cat, tx: s.isHttp ? "http" : "stdio" };
        return j.metadata?.next_cursor || j.metadata?.nextCursor || "";
      } catch { return ""; }
    };
    let url = base;
    const maxPages = q ? 25 : 2000;
    for (let pg = 0; pg < maxPages && url && gen === regGen; pg++) {
      let r = null;
      for (let attempt = 0; attempt < 3 && !r?.result?.body; attempt++) {
        if (attempt) await new Promise(res => setTimeout(res, 1500 * attempt));
        r = await Bridge.request("http.get", { url }, 30000).catch(() => null);
      }
      if (!r?.result?.body) break;
      const cur = ingest(r.result.body);
      if (pg % 5 === 0) push(list);      // progressive render
      url = cur ? base + "&cursor=" + encodeURIComponent(cur) : "";
    }
    if (gen !== regGen) return;
    if (!q) { reg = list; regAgeMs = 0; }
    push(list);
    if (!q && !url) regWrite(list);
  }

  const regItem = s => {
    const chips = [
      { t: s.cat, cls: "cat" },
      { t: s.isHttp ? "http" : "stdio", cls: "tx" },
    ];
    if (s.ver) chips.push({ t: "v" + s.ver, cls: "dim" });
    if (s.meta?.repo) chips.push({ t: "repo", cls: "src", tip: s.meta.repo });
    return {
      title: s.title || s.name, desc: s.desc, chips,
      icon: s.meta?.icon || null,
      group: s.cat,
      search: s.name,
    };
  };

  function regDrawer(s, body, foot) {
    body.innerHTML = ""; foot.innerHTML = "";
    if (s.meta?.repo) Library.ogBanner(body, s.meta.repo);
    body.appendChild(Library.kv("registry name", s.name, true));
    if (s.ver) body.appendChild(Library.kv("version", s.ver));
    if (s.meta?.pub) body.appendChild(Library.kv("published", new Date(s.meta.pub).toLocaleDateString()));
    body.appendChild(Library.kv("transport", s.isHttp ? "http (hosted)" : "stdio (local)"));
    if (s.desc) body.appendChild(el("div", "lib-regdesc", s.desc));
    if (s.meta?.pkgs?.length) {
      const p = el("div", "mcp-kv mcp-envwrap");
      p.appendChild(el("span", "mcp-k", "packages"));
      const t = el("table", "mcp-env");
      for (const pk of s.meta.pkgs) {
        const tr = el("tr");
        tr.append(el("td", "mcp-k mono", pk.type || "?"),
          el("td", "mcp-v mono", pk.id + (pk.hint ? "  ·  " + pk.hint : "")));
        t.appendChild(tr);
      }
      p.appendChild(t); body.appendChild(p);
    }
    const links = el("div", "lib-links");
    if (s.meta?.repo) links.appendChild(Library.link(s.meta.repo, "repository"));
    if (s.meta?.site) links.appendChild(Library.link(s.meta.site, "website"));
    links.appendChild(Library.link(
      `https://registry.modelcontextprotocol.io/v0/servers/${encodeURIComponent(s.name)}/versions/${encodeURIComponent(s.ver || "latest")}`,
      "registry entry"));
    body.appendChild(links);

    if (s.entry) {
      const ib = el("button", "lib-act lib-act-p"); ib.innerHTML = "install " + I("chevR");
      ib.onclick = () => {
        const opts = [{ label: "user", onClick: () => installServer(s, "user", ib) }];
        if (focusedCwd()) opts.push(
          { label: "project (.devin)", onClick: () => installServer(s, "project", ib) },
          { label: "project local", onClick: () => installServer(s, "local", ib) });
        Popup.show(ib, opts);
      };
      foot.appendChild(ib);
    }
    const cfg = el("button", "lib-act", "view config");
    cfg.onclick = () => {
      const pre = body.querySelector(".mcp-test-out") || el("pre", "mcp-test-out");
      pre.textContent = JSON.stringify({ [s.short]: s.entry }, null, 2);
      if (!pre.parentNode) body.appendChild(pre);
    };
    foot.appendChild(cfg);
  }

  function regTop() {
    const n = el("div", "lib-regnote");
    if (!reg && !regGen) return n;
    if (reg) {
      const d = regAgeMs / 864e5;
      n.textContent = `modelcontextprotocol.io — ${reg.length} servers` +
        (d > 0.04 ? ` (cached ${d >= 1 ? Math.round(d) + "d" : Math.round(d * 24) + "h"} ago — refresh to recrawl)` : "");
    } else n.textContent = "modelcontextprotocol.io — crawling…";
    return n;
  }

  // ---------- registration ----------

  Library.register({
    id: "mcp", title: "MCP servers", icon: "mcp", countNoun: "servers",
    subtabs: [{ id: "cfg", label: "Configured" }, { id: "reg", label: "Registry" }],
    facets: v => v === "reg"
      ? [{ id: "cat", label: "category" }, { id: "tx", label: "transport" }]
      : [{ id: "scope", label: "scope" }, { id: "tx", label: "transport" }],
    scan: v => { curView = v; return v === "reg" ? regScan() : cfgScan(); },
    item: it => it.kind === "reg" ? regItem(it) : cfgItem(it),
    drawer: (it, body, foot) => it.kind === "reg" ? regDrawer(it, body, foot) : cfgDrawer(it, body, foot),
    topDom: v => v === "reg" ? regTop() : agentDom(),
    bottomDom: v => v === "cfg" ? cfgBottom() : null,
    onSearch: q => {
      if (curView !== "reg") return false;       // configured → shell filters
      regQ = q;
      clearTimeout(regTimer);
      if (reg) { Library.setItems(regFilter(q), "mcp", "reg"); return true; }
      regTimer = setTimeout(() => loadReg(q), 350);
      return true;
    },
    onRefresh: () => {
      reg = null; regGen++;
      Bridge.request("mcpreg.set", { list: [] }, 15000).catch(() => { });
      Library.reload();
    },
    empty: v => v === "reg"
      ? "crawling the registry — first page lands shortly…"
      : "no MCP servers configured — install from the Registry tab or + add below",
  });

  return { open: () => Library.open("mcp") };
})();
