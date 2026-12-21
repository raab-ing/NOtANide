"use strict";
// remote.js — remote agent hosts: `devin acp` spawned over SSH.
// Parity with Devin Desktop's Remote agent hosts: saved hosts, status dots,
// a server icon in the sidebar, and transcript recovery on reconnect
// (session/load on the remote sid — the remote sessions.db owns history).
//
// Wire: acp.spawn {host:{target,bin}} → AcpHost launches
//   ssh -T -o BatchMode=yes <target> "<bin> acp"   (NDJSON over the channel)
// remote.probe {target,bin} → {up,hasDevin,ms,err}
// remote.list  {target,bin,dir} → {code,stdout,err} (devin list --format json)
// Auth on the far side flows through the same ACP authenticate call — the
// remote host only needs the devin binary, no credential file.

const Remote = {
  status: {},     // hostId → {up, hasDevin, ms, err, at}
  sessions: {},   // hostId → normalized sidebar rows
  _probing: {},

  hosts() {
    const hs = (App.remoteHosts ||= []);
    // collapse target-dupes left by older builds — the first row wins and
    // inherits any probe status / session list the dropped row held
    const seen = new Set(), drop = [];
    for (let i = 0; i < hs.length; i++) {
      const k = (hs[i].target || "").toLowerCase();
      if (k && seen.has(k)) drop.push(i); else seen.add(k);
    }
    for (let i = drop.length - 1; i >= 0; i--) {
      const dead = hs.splice(drop[i], 1)[0];
      const keep = hs.find(h => (h.target || "").toLowerCase() === (dead.target || "").toLowerCase());
      if (keep) {
        if (Remote.status[dead.id] && !Remote.status[keep.id]) Remote.status[keep.id] = Remote.status[dead.id];
        if (Remote.sessions[dead.id] && !Remote.sessions[keep.id]) Remote.sessions[keep.id] = Remote.sessions[dead.id];
      }
      delete Remote.status[dead.id]; delete Remote.sessions[dead.id];
    }
    return hs;
  },
  byId(id) { return Remote.hosts().find(h => h.id === id) || null; },

  add(fields) {
    const h = {
      id: "h" + Math.random().toString(36).slice(2, 8),
      label: (fields.label || fields.target || "host").trim(),
      target: (fields.target || "").trim(),
      bin: (fields.bin || "devin").trim() || "devin",
      dir: (fields.dir || "").trim(),
      auto: !!fields.auto,
    };
    // one entry per SSH target — re-adding the same box edits it
    const ex = Remote.hosts().find(x => x.target.toLowerCase() === h.target.toLowerCase());
    if (ex) { Remote.update(ex, { label: h.label, bin: h.bin, dir: h.dir, auto: h.auto }); return ex; }
    Remote.hosts().push(h);
    App.saveSoon();
    return h;
  },

  update(h, fields) {
    Object.assign(h, fields);
    App.saveSoon();
    Sidebar.refreshSoon();
  },

  remove(id) {
    App.remoteHosts = Remote.hosts().filter(h => h.id !== id);
    delete Remote.status[id]; delete Remote.sessions[id];
    App.saveSoon();
    Sidebar.refreshSoon();
  },

  // ---- wire ----

  async probe(h) {
    if (Remote._probing[h.id]) return Remote._probing[h.id];
    Remote._probing[h.id] = (async () => {
      const st = Remote.status[h.id] = { ...(Remote.status[h.id] || {}), probing: true };
      Remote.paintDots();
      try {
        const r = await Bridge.request("remote.probe",
          { target: h.target, bin: h.bin || "devin" }, 20000);
        Object.assign(st, { probing: false, up: !!r.up, hasDevin: !!r.hasDevin,
          ms: r.ms || 0, err: r.err || "", ver: r.ver || "", os: r.os || "",
          at: Date.now() });
      } catch (e) {
        Object.assign(st, { probing: false, up: false, hasDevin: false,
          err: String(e.message || e), at: Date.now() });
      }
      Remote.paintDots();
      delete Remote._probing[h.id];
      return st;
    })();
    return Remote._probing[h.id];
  },

  async refreshSessions(h) {
    const r = await Bridge.request("remote.list",
      { target: h.target, bin: h.bin || "devin", dir: h.dir || "" }, 25000)
      .catch(e => ({ err: String(e) }));
    if (r.err || (r.code && r.code !== 0)) {
      toast(`${h.label}: list failed — ${(r.err || "exit " + r.code).split("\n")[0]}`, true);
      return [];
    }
    let rows = [];
    try { rows = JSON.parse(r.stdout || "[]"); } catch { }
    Remote.sessions[h.id] = rows.map(x => ({
      id: x.id || x.short_id,
      title: x.title || "",
      dir: x.working_directory || "",
      lastActivity: x.last_activity_at || 0,
      host: h.id,
      remote: true,
    })).filter(x => x.id);
    Sidebar.refreshSoon();
    return Remote.sessions[h.id];
  },

  async connect(h) {
    const st = await Remote.probe(h);
    if (!st.up) { toast(`${h.label}: unreachable — ${st.err || "ssh failed"}`, true); return false; }
    if (!st.hasDevin) { toast(`${h.label}: reachable, but '${h.bin}' isn't installed there`, true); return false; }
    await Remote.refreshSessions(h);
    toast(`${h.label}: connected — ${(Remote.sessions[h.id] || []).length} session(s)`);
    return true;
  },

  boot() {
    for (const h of Remote.hosts()) if (h.auto) Remote.connect(h);
  },

  // shared host-menu rows — the ▾ split-button and the Agents menu both use
  // these; dot spans carry data-rdot so paintDots() updates them live when
  // a probe finishes while the menu is open
  menuItems(anchor, title) {
    const items = [{ header: title || "Remote hosts" }];
    for (const h of Remote.hosts()) {
      const st = Remote.status[h.id] || {};
      const ok = !!(st.at && st.up && st.hasDevin);
      const kind = (h.target || "").startsWith("wsl:") ? "wsl · " : "";
      const desc = st.probing ? "probing…" : !st.at ? "not probed" :
        !st.up ? ("unreachable" + (st.err ? " — " + st.err : "")) :
        !st.hasDevin ? "devin not installed" :
        `connected${st.ver ? " · " + st.ver : ""}${st.os ? " · " + st.os : ""} · ${st.ms}ms`;
      items.push({ icon: I(kind ? "wsl" : "server"), label: h.label, desc: kind + desc, dis: !ok,
        why: ok ? "" : `Can't start a session — ${desc}. Only green (connected + devin installed) hosts are selectable.`,
        tail: `<span data-rdot="${h.id}">${Remote.dot(h)}</span>`,
        onClick: () => Remote.newSession(h, anchor) });
      if (!st.at && !st.probing) Remote.probe(h);   // stale → refresh dots live
    }
    if (!Remote.hosts().length) items.push({ label: "No remote hosts", dis: true });
    return items;
  },

  newSession(h, anchor) {
    Popup.prompt(anchor || CtxMenu.at(),
      `New session on ${h.label} — working directory`, v => {
        v = (v || "").trim();
        if (!v) return;
        App.openPane({ cwd: v, host: h });
      }, h.dir || "");
  },

  // status dot for sidebar group headers / manager rows
  dot(h) {
    const st = Remote.status[h.id];
    if (st?.probing) return `<span class="rd probing" title="probing…"></span>`;
    if (!st?.at) return `<span class="rd" title="not probed"></span>`;
    if (!st.up) return `<span class="rd down" title="unreachable — ${esc(st.err || "")}"></span>`;
    if (!st.hasDevin) return `<span class="rd nodev" title="reachable — devin not installed"></span>`;
    return `<span class="rd up" title="connected${st.ver ? " · " + esc(st.ver) : ""}${st.os ? " · " + esc(st.os) : ""} · ${st.ms}ms"></span>`;
  },
  paintDots() {
    for (const h of Remote.hosts()) {
      const n = document.querySelector(`[data-rdot="${h.id}"]`);
      if (n) n.outerHTML = `<span data-rdot="${h.id}">${Remote.dot(h)}</span>`;
    }
    Sidebar.refreshSoon();
  },

  // ---- manager overlay ----

  manager() {
    const root = el("div", "dbtools remote-mgr");
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Remote agent hosts">
        <div class="dbt-head">
          <span class="dbt-ttl">Remote agent hosts</span>
          <span class="dbt-sub">devin acp over SSH or WSL — sessions live on the remote machine</span>
          <button class="dbt-x">${I('x')}</button>
        </div>
        <div class="dbt-body">
          <div class="rm-rows"></div>
          <div class="rm-add">
            <div class="rm-addt">Add host</div>
            <div class="rm-grid">
              <label>Label<input id="rmLabel" placeholder="my-server"></label>
              <label>SSH target<input id="rmTarget" placeholder="user@host, ssh-config alias, or wsl:Distro"></label>
              <label>devin binary<input id="rmBin" placeholder="devin" value="devin"></label>
              <label>Default dir<input id="rmDir" placeholder="~ or C:\\dev"></label>
              <label class="rm-auto"><input type="checkbox" id="rmAuto"> connect on startup</label>
              <button class="rm-go" id="rmAdd">Add + probe</button>
            </div>
            <div class="rm-wsl"><button class="rm-btn" id="rmWsl" title="List WSL distros on this machine">${I('wsl')} WSL distros…</button><span class="rm-wslist"></span></div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(root);
    showOverlay(root);
    const close = () => root.remove();
    $(".dbt-back", root).onclick = close;
    $(".dbt-x", root).onclick = close;

    const rowsEl = $(".rm-rows", root);
    const renderRows = () => {
      rowsEl.innerHTML = "";
      const hs = Remote.hosts();
      if (!hs.length) {
        rowsEl.innerHTML = `<div class="rm-empty">No remote hosts yet — sessions run on the remote machine's filesystem and are reached over SSH (KeeAgent keys).</div>`;
      }
      for (const h of hs) {
        const st = Remote.status[h.id] || {};
        const n = (Remote.sessions[h.id] || []).length;
        const row = el("div", "rm-row");
        row.innerHTML = `
          <span data-rdot="${h.id}">${Remote.dot(h)}</span>
          <div class="rm-id">
            <div class="rm-name">${esc(h.label)}</div>
            <div class="rm-tgt">${esc(h.target)}${h.dir ? " · " + esc(h.dir) : ""}${h.bin !== "devin" ? " · " + esc(h.bin) : ""}</div>
          </div>
          <span class="rm-info">${st.up ? (st.ver ? esc(st.ver) + " · " : "") + n + " sess · " + (st.ms || "?") + "ms" : (st.err ? esc(st.err.split("\n")[0]) : "")}</span>
          <label class="rm-autol" title="Connect on startup"><input type="checkbox" ${h.auto ? "checked" : ""}>auto</label>
          <button class="rm-btn" data-a="new" title="New session on this host">${I('plus')}</button>
          <button class="rm-btn" data-a="probe" title="Probe / reconnect">${I('refresh')}</button>
          <button class="rm-btn" data-a="edit" title="Edit">${I('edit')}</button>
          <button class="rm-btn danger" data-a="del" title="Remove host">${I('x')}</button>`;
        $(".rm-autol input", row).onchange = e => { h.auto = e.target.checked; App.saveSoon(); };
        row.querySelectorAll(".rm-btn").forEach(b => b.onclick = async () => {
          const a = b.dataset.a;
          if (a === "new") Remote.newSession(h, b);
          else if (a === "probe") { await Remote.connect(h); renderRows(); }
          else if (a === "del") {
            // click-again-to-confirm — same pattern as dbtools destructive acts
            if (b.dataset.arm) { Remote.remove(h.id); renderRows(); }
            else { b.dataset.arm = "1"; b.textContent = "sure?"; b.classList.add("armed");
              setTimeout(() => { delete b.dataset.arm; b.innerHTML = I("x"); b.classList.remove("armed"); }, 2600); }
          }
          else if (a === "edit") {
            $("#rmLabel", root).value = h.label;
            $("#rmTarget", root).value = h.target;
            $("#rmBin", root).value = h.bin;
            $("#rmDir", root).value = h.dir;
            $("#rmAuto", root).checked = h.auto;
            $("#rmAdd", root).textContent = "Save";
            $("#rmAdd", root).dataset.edit = h.id;
          }
        });
        rowsEl.appendChild(row);
      }
    };
    renderRows();
    Remote.hosts().forEach(h => { if (!Remote.status[h.id]?.at) Remote.probe(h).then(renderRows); });

    $("#rmAdd", root).onclick = async e => {
      const f = {
        label: $("#rmLabel", root).value,
        target: $("#rmTarget", root).value,
        bin: $("#rmBin", root).value,
        dir: $("#rmDir", root).value,
        auto: $("#rmAuto", root).checked,
      };
      if (!f.target) { toast("target required (user@host, ssh alias, or wsl:Distro)", true); return; }
      const editId = e.currentTarget.dataset.edit;
      let h;
      if (editId) {
        h = Remote.byId(editId);
        Remote.update(h, f);
        e.currentTarget.textContent = "Add + probe";
        delete e.currentTarget.dataset.edit;
      } else {
        h = Remote.add(f);
      }
      ["#rmLabel", "#rmTarget", "#rmDir"].forEach(s => $(s, root).value = "");
      renderRows();
      Remote.connect(h).then(renderRows);
    };

    // WSL discovery — wsl -l -q via the bridge, each distro click-fills
    // the target field as wsl:<distro> (kind shares the ssh code path).
    $("#rmWsl", root).onclick = async () => {
      const listEl = $(".rm-wslist", root);
      listEl.textContent = "…";
      const r = await Bridge.request("wsl.list", {}, 10000).catch(() => null);
      const ds = r?.distros || [];
      listEl.innerHTML = "";
      if (!ds.length) { listEl.textContent = " no distros (WSL not installed?)"; return; }
      for (const d of ds) {
        const b = el("button", "rm-btn", esc(d));
        b.onclick = () => {
          $("#rmTarget", root).value = "wsl:" + d;
          if (!$("#rmLabel", root).value) $("#rmLabel", root).value = "WSL " + d;
          $("#rmDir", root).placeholder = "/home/you/project";
        };
        listEl.appendChild(b);
      }
    };
  },
};
window.Remote = Remote;
