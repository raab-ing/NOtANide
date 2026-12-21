// clitools.js — the `devin` CLI surface: doctor, plugins, rules, update,
// migrate. Runs the real bundled devin.exe through shell.exec (cmd /c) so
// the panel shows exactly what the terminal would — not a reimplementation.
// Read ops are plain buttons; mutating ops (install/remove/update/prune/
// migrate) arm-then-confirm like the dbtools destructive pattern.
"use strict";

const CliTools = (() => {
  let root, tab = "doctor";

  const exe = () => `"${App.devinExe || "devin"}"`;
  async function run(args, timeoutMs = 60000, cwd = "") {
    const r = await Bridge.request("shell.exec",
      { cmd: `${exe()} ${args}`, cwd, timeoutMs }, timeoutMs + 5000)
      .catch(e => ({ result: { code: -1, stdout: "", stderr: String(e) } }));
    return r.result || { code: -1, stdout: "", stderr: "no result" };
  }
  const j = s => { try { return JSON.parse(s); } catch { return null; } };

  function open(t) {
    if (!root) build();
    tab = t || tab;
    showOverlay(root);
    paintTabs();
    refresh();
  }

  function build() {
    root = el("div", "dbtools clitools hidden");
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Devin CLI" style="width:min(760px,94vw)">
        <div class="dbt-head">
          <span class="dbt-ttl">Devin CLI</span>
          <span class="dbt-path" id="ctExe" title=""></span>
          <button class="dbt-x" title="Close">${I('x')}</button>
        </div>
        <div class="wl-tabs" id="ctTabs"></div>
        <div class="dbt-twrap" id="ctBody" style="max-height:56vh;overflow:auto"></div>
        <div class="dbt-note" id="ctNote"></div>
      </div>`;
    document.body.appendChild(root);
    $(".dbt-back", root).onclick = () => root.classList.add("hidden");
    $(".dbt-x", root).onclick = () => root.classList.add("hidden");
    $("#ctExe", root).textContent = App.devinExe || "devin";
    $("#ctExe", root).title = App.devinExe || "devin";
  }

  const TABS = [
    ["doctor", "Doctor"], ["plugins", "Plugins"], ["rules", "Rules"],
    ["update", "Update"], ["migrate", "Migrate"],
  ];
  function paintTabs() {
    const w = $("#ctTabs", root); w.innerHTML = "";
    for (const [id, label] of TABS) {
      const b = el("button", "wl-tab" + (tab === id ? " on" : ""), label);
      b.onclick = () => { tab = id; paintTabs(); refresh(); };
      w.appendChild(b);
    }
  }
  const note = t => { $("#ctNote", root).textContent = t || ""; };
  const body = () => $("#ctBody", root);

  function refresh() {
    body().innerHTML = `<div class="ct-busy">running devin ${tab}…</div>`;
    note("");
    ({ doctor, plugins, rules, update, migrate })[tab]();
  }

  // shared arm-then-run destructive button
  function armBtn(label, title, fn) {
    const b = el("button", "rm-btn ct-arm", label);
    if (title) b.title = title;
    b.onclick = async () => {
      if (!b.dataset.arm) {
        b.dataset.arm = "1"; b.textContent = "sure?"; b.classList.add("armed");
        setTimeout(() => { if (b.isConnected) { delete b.dataset.arm; b.textContent = label; b.classList.remove("armed"); } }, 3000);
        return;
      }
      b.disabled = true; b.textContent = "…";
      await fn();
      refresh();
    };
    return b;
  }

  // ---- Doctor ----
  async function doctor() {
    const r = await run("doctor --json");
    const d = j(r.stdout);
    if (!d) { body().textContent = r.stdout + r.stderr || "no output"; return; }
    const w = body(); w.innerHTML = "";
    const head = el("div", "ct-doctor-head " + (d.ok ? "ok" : "bad"));
    head.innerHTML = (d.ok ? I("check") + " all checks pass" : I("x") + " issues found");
    w.appendChild(head);
    for (const c of d.checks || []) {
      const row = el("div", "ct-check " + (c.status || ""));
      row.innerHTML = `<span class="ct-st">${{ pass: I("check"), warn: "!", fail: I("x") }[c.status] || "?"}</span>
        <span class="ct-name">${esc(c.check)}</span>
        <span class="ct-det">${esc(c.detail || "")}</span>`;
      w.appendChild(row);
    }
    note(`devin doctor — ${d.checks?.length || 0} checks · exit ${r.code}`);
  }

  // ---- Plugins ----
  // Agent-side wire is the rich path — `plugins/{list,install,remove,refresh}`
  // run on any attached session (pluginKey-scoped, verified param shapes).
  // The raw CLI wants interactive `auth login` state the IDE credentials
  // don't provide, so it stays a read-only fallback note.
  async function plugins() {
    const w = body(); w.innerHTML = "";
    const sess = App.panes[App.focused];
    const live = sess?.sessionId && sess.conn?.alive;
    if (!live) {
      w.innerHTML = `<div class="ct-busy">no attached session — open a pane first (agent-side plugin ops ride its conn)</div>`;
    } else {
      const bar = el("div", "ct-bar");
      bar.appendChild(el("span", "ct-hint", `on ${sess.title || sess.sessionId}:`));
      const inp = el("input", "ct-src"); inp.placeholder = "pluginKey to install (marketplace catalog)";
      bar.appendChild(inp);
      const inst = el("button", "rm-btn", "install");
      inst.onclick = async () => {
        const k = inp.value.trim(); if (!k) { toast("pluginKey required", true); return; }
        inst.disabled = true;
        try {
          const r = await sess.conn.call("_cognition.ai/plugins/install",
            { sessionId: sess.sessionId, pluginKey: k }, 120000);
          note("installed " + k + " — " + JSON.stringify(r).slice(0, 120));
        } catch (e) { note("install failed — " + (e.message || e)); }
        refresh();
      };
      bar.appendChild(inst);
      const ref = el("button", "rm-btn"); ref.innerHTML = I("refresh") + " refresh";
      ref.onclick = async () => {
        try {
          const r = await sess.conn.call("_cognition.ai/plugins/refresh",
            { sessionId: sess.sessionId }, 30000);
          note("refresh — " + (r?.changed ? "changed" : "no changes"));
        } catch (e) { note("refresh failed — " + (e.message || e)); }
      };
      bar.appendChild(ref);
      w.appendChild(bar);
      let items = [];
      try {
        const r = await sess.conn.call("_cognition.ai/plugins/list",
          { sessionId: sess.sessionId }, 15000);
        items = r?.plugins || [];
      } catch (e) { w.appendChild(el("div", "ct-busy", "plugins/list failed — " + (e.message || e))); }
      const tbl = el("table", "dbt-t ct-tbl");
      for (const x of items) {
        const key = x.pluginKey || x.name || "?";
        const tr = el("tr", "wl-row");
        tr.innerHTML = `<td><b>${esc(key)}</b></td>
          <td><span class="dim">${esc(x.state || "")}</span></td>
          <td><span class="dim" style="font-size:10px">${esc(x.source?.kind || x.origins?.[0]?.kind || "")}</span></td>`;
        const td = el("td"); td.style.textAlign = "right";
        td.appendChild(armBtn("remove", `plugins/remove ${key}`, async () => {
          const rr = await sess.conn.call("_cognition.ai/plugins/remove",
            { sessionId: sess.sessionId, pluginKey: key }, 60000);
          note("removed " + key + " — " + JSON.stringify(rr).slice(0, 100));
        }));
        tr.appendChild(td);
        tbl.appendChild(tr);
      }
      w.appendChild(items.length ? tbl : el("div", "ct-busy", "no plugins installed on this session"));
    }
    // CLI list as a secondary read-only surface (auth-gated upstream)
    const cli = el("div", "ct-cli");
    cli.appendChild(el("div", "ct-hint2", "devin plugins list (raw CLI):"));
    const r = await run("plugins list");
    cli.appendChild(el("pre", "ct-pre", esc(r.stdout.trim() || r.stderr.trim() || "(no output)")));
    w.appendChild(cli);
    note(`agent wire${live ? "" : " unavailable"} · cli exit ${r.code}`);
  }

  // ---- Rules ----
  async function rules() {
    const r = await run("rules list");
    const w = body(); w.innerHTML = "";
    const bar = el("div", "ct-bar");
    const p = el("button", "rm-btn", "rule paths");
    p.onclick = async () => {
      const rr = await run("rules paths");
      note(rr.stdout.trim() || rr.stderr.trim());
    };
    bar.appendChild(p);
    w.appendChild(bar);
    const pre = el("pre", "ct-pre", esc(r.stdout.trim() || "(no rules)"));
    w.appendChild(pre);
    note(`devin rules list · exit ${r.code} — session-scoped list also lives in the pane's Agent config panel`);
  }

  // ---- Update ----
  async function update() {
    const w = body(); w.innerHTML = "";
    const v = await run("version", 15000);
    const card = el("div", "ct-upd");
    card.innerHTML = `<div class="ct-ver">${esc((v.stdout || v.stderr || "version unknown").trim())}</div>`;
    const bar = el("div", "ct-bar");
    bar.appendChild(armBtn("check + install update", "devin update — downloads and installs if newer", async () => {
      const rr = await run("update", 120000);
      note(rr.stdout.trim() || rr.stderr.trim() || `exit ${rr.code}`);
    }));
    bar.appendChild(armBtn("force reinstall", "devin update --force — reinstalls even at latest", async () => {
      const rr = await run("update --force", 120000);
      note(rr.stdout.trim() || rr.stderr.trim() || `exit ${rr.code}`);
    }));
    card.appendChild(bar);
    card.appendChild(el("div", "ct-hint2",
      "updates the shared devin.exe — open panes keep their running agent; the next spawn picks the new build."));
    w.appendChild(card);
    note("devin update");
  }

  // ---- Migrate ----
  async function migrate() {
    const w = body(); w.innerHTML = "";
    const card = el("div", "ct-upd");
    card.appendChild(el("div", "ct-hint2",
      "one-shot config migrations the CLI ships — each runs in the working dir you give it:"));
    const cwd = el("input", "ct-src"); cwd.placeholder = "project dir to migrate in";
    card.appendChild(cwd);
    const bar = el("div", "ct-bar");
    bar.appendChild(armBtn("migrate hooks", ".windsurf/hooks.json → .devin/hooks.v1.json", async () => {
      const rr = await run("migrate hooks", 60000, cwd.value.trim());
      note(rr.stdout.trim() || rr.stderr.trim() || `exit ${rr.code}`);
    }));
    bar.appendChild(armBtn("migrate workflows", "workflows → skills, removes originals", async () => {
      const rr = await run("migrate workflows", 60000, cwd.value.trim());
      note(rr.stdout.trim() || rr.stderr.trim() || `exit ${rr.code}`);
    }));
    card.appendChild(bar);
    w.appendChild(card);
    note("devin migrate — runs in the shown dir");
  }

  return { open };
})();
window.CliTools = CliTools;
