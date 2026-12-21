// wirelists.js — agent-advertised config lists: rules, hooks, plugins.
// Read-only views of what the attached agent actually loads (works for
// remote agents too — the data comes over the wire, not our filesystem).
const WireLists = (() => {
  let root, sess, tab = "rules";

  const TABS = [
    ["rules", "Rules", "rules"],
    ["hooks", "Hooks", "hooks"],
    ["plugins", "Plugins", "plugins"],
  ];

  function open(s, t) {
    sess = s; tab = t || "rules";
    if (!root) build();
    showOverlay(root);
    paintTabs();
    refresh();
  }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Agent configuration" style="width:min(720px,94vw)">
        <div class="dbt-head">
          <span class="dbt-title">Agent configuration</span>
          <span class="dbt-path" id="wlSess"></span>
          <button class="dbt-x" title="Close">${I('x')}</button>
        </div>
        <div class="wl-tabs" id="wlTabs"></div>
        <div class="dbt-twrap" style="max-height:52vh"><table class="dbt-t"><tbody id="wlRows"></tbody></table></div>
        <div class="dbt-note" id="wlNote"></div>
      </div>`;
    document.body.appendChild(root);
    $(".dbt-back", root).onclick = () => root.classList.add("hidden");
    $(".dbt-x", root).onclick = () => root.classList.add("hidden");
    root.addEventListener("keydown", e => { if (e.key === "Escape") root.classList.add("hidden"); });
  }

  function paintTabs() {
    const w = $("#wlTabs", root);
    w.innerHTML = "";
    for (const [id, label] of TABS) {
      const b = el("button", "wl-tab" + (tab === id ? " on" : ""), label);
      b.onclick = () => { tab = id; paintTabs(); refresh(); };
      w.appendChild(b);
    }
  }

  async function refresh() {
    const tb = $("#wlRows", root), note = $("#wlNote", root);
    $("#wlSess", root).textContent = sess?.sessionId || "";
    note.textContent = "";
    if (!sess?.sessionId || !sess.conn?.alive) {
      tb.innerHTML = `<tr><td class="dim">no live session — open a pane first</td></tr>`;
      return;
    }
    tb.innerHTML = `<tr><td class="dim">loading…</td></tr>`;
    let r;
    try {
      r = await sess.conn.call(`_cognition.ai/${tab}/list`,
        { sessionId: sess.sessionId, ...(tab === "skills" ? { cwd: sess.cwd } : {}) }, 15000);
    } catch (e) {
      tb.innerHTML = `<tr><td class="dim">${esc(String(e.message || e))}</td></tr>`;
      return;
    }
    const items = r?.[tab] || [];
    tb.innerHTML = "";
    if (!items.length) { tb.innerHTML = `<tr><td class="dim">none</td></tr>`; return; }

    if (tab === "rules") {
      for (const x of items) tb.appendChild(row(
        `<b>${esc(x.name || "?")}</b>`,
        `<span class="dim">${esc(x.providerLabel || x.provider || "")}</span>`,
        `<span class="wl-path" title="${esc(x.path || "")}">${esc(x.path || "")}</span>`));
      note.textContent = "rules the agent applies — paths open in the OS editor via click";
      tb.querySelectorAll(".wl-path").forEach(p =>
        p.onclick = () => Bridge.send({ kind: "openPath", path: p.textContent }));
    } else if (tab === "hooks") {
      for (const x of items) tb.appendChild(row(
        `<b>${esc(x.name || x.id || "?")}</b>`,
        `<span class="dim">${esc((x.events || []).join(", ") || x.provider || "")}</span>`,
        `<span class="wl-path" title="${esc(x.sourcePath || "")}">${esc(x.sourcePath || "")}</span>`));
    } else if (tab === "plugins") {
      for (const x of items) tb.appendChild(row(
        `<b>${esc(x.pluginKey || x.name || "?")}</b>`,
        `<span class="dim">${esc(x.state || "")}</span>`,
        `<span class="wl-path" title="${esc(x.origins?.[0]?.path || x.source?.bundleId || "")}">${esc(x.source?.kind || x.origins?.[0]?.kind || "")}</span>`));
    }
  }

  function row(a, b, c) {
    const tr = el("tr", "wl-row");
    tr.innerHTML = `<td>${a}</td><td>${b}</td><td>${c}</td>`;
    return tr;
  }

  return { open };
})();
