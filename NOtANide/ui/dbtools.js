// dbtools.js — sessions.db health + pruning panel. Opened from the topbar
// `db` chip. Preview-first destructive flow: every mode runs a dry pass and
// shows exact counts before the Prune button becomes armed (two-step click).
"use strict";

const DbTools = (() => {
  let root, stats, busy = false;

  const fmtB = b => b >= 1073741824 ? (b / 1073741824).toFixed(2) + " GB"
    : b >= 1048576 ? (b / 1048576).toFixed(1) + " MB"
    : b >= 1024 ? (b / 1024).toFixed(0) + " KB" : (b | 0) + " B";
  const openSids = () => Object.keys(App.paneBySid || {});
  const mode = () => ($("input[name=dbmode]:checked", root)?.value) || "dead";

  // all management panels share the .dbtools surface — show only one
  window.showOverlay = r => {
    document.querySelectorAll(".dbtools").forEach(p => { if (p !== r) p.classList.add("hidden"); });
    r.classList.remove("hidden");
    // one global Esc closer for every overlay on this surface — panels that
    // skipped their own handler (remote manager, filters) still close.
    if (!window._ovlEsc) {
      window._ovlEsc = true;
      document.addEventListener("keydown", e => {
        if (e.key === "Escape") {
          if (e.target?.closest?.("input,textarea,select")) return;
          const vis = document.querySelector(".dbtools:not(.hidden)");
          if (vis) { e.stopPropagation(); vis.classList.add("hidden"); }
          return;
        }
        // focus trap — Tab cycles within the visible panel
        if (e.key === "Tab") {
          const vis = document.querySelector(".dbtools:not(.hidden) .dbt-panel");
          if (!vis) return;
          const f = [...vis.querySelectorAll("button,input,select,textarea,[tabindex],[href]")]
            .filter(x => !x.disabled && x.offsetParent !== null);
          if (!f.length) return;
          const i = f.indexOf(document.activeElement);
          let n;
          if (e.shiftKey) n = i <= 0 ? f.length - 1 : i - 1;
          else n = i < 0 || i === f.length - 1 ? 0 : i + 1;
          e.preventDefault();
          f[n].focus();
        }
      });
    }
  };

  function open() {
    if (!root) build();
    showOverlay(root);
    $("#dbtBusy", root).classList.add("hidden");
    refresh();
  }
  function close() { if (root) root.classList.add("hidden"); }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Database tools">
        <div class="dbt-head">
          <span class="dbt-title">Database — sessions.db</span>
          <span class="dbt-path" id="dbtPath"></span>
          <button class="dbt-x" id="dbtX" title="Close">${I('x')}</button>
        </div>
        <div class="dbt-stats" id="dbtStats"><div class="shimmer-block" style="width:60%;margin:4px 0"></div></div>
        <div class="dbt-sec">Largest sessions <span class="dbt-note">(protected sessions can't be pruned)</span></div>
        <div class="dbt-twrap"><table class="dbt-t">
          <thead><tr><th>session</th><th class="r">messages</th><th class="r">size</th><th class="r">last activity</th><th></th></tr></thead>
          <tbody id="dbtRows"></tbody>
        </table></div>
        <div class="dbt-sec">Prune</div>
        <div class="dbt-modes">
          <label class="dbt-mode"><input type="radio" name="dbmode" value="keep" checked>
            <span><span class="dbt-l1"><b>Keep newest</b>&nbsp;<input id="dbtKeep" type="number" min="10" step="50" value="500" class="dbt-num">&nbsp;messages per session</span>
            <span class="dbt-note">trims the oldest rows of every unprotected session</span></span></label>
          <label class="dbt-mode"><input type="radio" name="dbmode" value="age">
            <span><span class="dbt-l1"><b>Older than</b>&nbsp;<input id="dbtDays" type="number" min="1" step="1" value="7" class="dbt-num">&nbsp;days</span>
            <span class="dbt-note">deletes old transcript rows across all unprotected sessions</span></span></label>
          <label class="dbt-mode"><input type="radio" name="dbmode" value="dead">
            <span><b>Inactive sessions</b>
            <span class="dbt-note">drops full transcripts of sessions not open or held by Devin — titles & usage stats kept</span></span></label>
        </div>
        <div class="dbt-opts">
          <label><input type="checkbox" id="dbtBackup" checked> back up first <span class="dbt-note">(VACUUM INTO → backups/)</span></label>
          <label><input type="checkbox" id="dbtVacuum" checked> reclaim disk <span class="dbt-note">(VACUUM — can take a while)</span></label>
        </div>
        <div class="dbt-preview" id="dbtPrev"><span class="dim">preview: —</span></div>
        <div class="dbt-foot">
          <span class="dbt-note">sessions rows, titles and usage stats (credits/ACU) are never deleted</span>
          <button class="dbt-prune" id="dbtPrune" disabled>Prune</button>
        </div>
        <div class="dbt-busy hidden" id="dbtBusy"><div class="dbt-spin"></div><span id="dbtBusyTxt">pruning…</span></div>
      </div>`;
    document.body.appendChild(root);
    $(".dbt-back", root).onclick = close;
    $("#dbtX", root).onclick = close;
    root.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
    let pvT;
    const repreview = () => { clearTimeout(pvT); pvT = setTimeout(preview, 250); };
    $$("input[name=dbmode]", root).forEach(r => r.onchange = repreview);
    $("#dbtKeep", root).oninput = repreview;
    $("#dbtDays", root).oninput = repreview;
    $("#dbtKeep", root).onclick = () => { $("input[value=keep]", root).checked = true; repreview(); };
    $("#dbtDays", root).onclick = () => { $("input[value=age]", root).checked = true; repreview(); };
    $("#dbtPrune", root).onclick = onPrune;
  }

  async function refresh() {
    const st = $("#dbtStats", root);
    st.innerHTML = '<div class="shimmer-block" style="width:60%;margin:4px 0"></div>';
    try {
      const r = await Bridge.request("db.stats", { protect: openSids() }, 30000);
      stats = r.stats;
      renderStats();
      preview();
    } catch (e) {
      st.innerHTML = `<span class="dbt-err">stats failed: ${esc(e.message)}</span>`;
    }
  }

  function renderStats() {
    const s = stats;
    $("#dbtPath", root).textContent = "";
    $("#dbtStats", root).innerHTML = "";
    const chips = [
      ["file", fmtB(s.bytes)], ["wal", fmtB(s.walBytes)],
      ["messages", s.msgRows.toLocaleString()],
      ["payload", fmtB(s.payloadBytes)],
      ["oldest", s.oldest ? new Date(s.oldest * 1000).toLocaleDateString() : "—"],
      ["newest", s.newest ? new Date(s.newest * 1000).toLocaleDateString() : "—"],
      ["sessions", s.sessions.length],
    ];
    for (const [k, v] of chips) {
      const c = el("div", "dbt-chip");
      c.append(el("span", "dbt-ck", k), el("span", "dbt-cv", String(v)));
      $("#dbtStats", root).appendChild(c);
    }
    if (s.err) $("#dbtStats", root).appendChild(el("div", "dbt-err", s.err));
    const tb = $("#dbtRows", root); tb.innerHTML = "";
    for (const u of s.sessions.slice(0, 25)) {
      const tr = el("tr", u.protected ? "prot" : "");
      tr.append(
        el("td", "t", u.title || u.id.slice(0, 8)),
        el("td", "r", u.msgs.toLocaleString()),
        el("td", "r", fmtB(u.bytes)),
        el("td", "r", u.lastActivity ? ago(u.lastActivity) : "—"));
      const state = el("td", "r");
      if (u.locked) state.append(el("span", "dbt-badge lock", "in use"));
      else if (u.protected) state.append(el("span", "dbt-badge", "open"));
      tr.append(state);
      tb.appendChild(tr);
    }
  }

  function params(dry) {
    const m = mode();
    return {
      mode: m, dry,
      beforeTs: m === "age" ? Math.floor(Date.now() / 1000) - (+$("#dbtDays", root).value || 1) * 86400 : 0,
      keepLast: m === "keep" ? Math.max(10, +$("#dbtKeep", root).value || 10) : 0,
      backup: $("#dbtBackup", root).checked && !dry,
      vacuum: $("#dbtVacuum", root).checked && !dry,
      protect: openSids(),
    };
  }

  let previewGen = 0;
  async function preview() {
    if (!stats || busy) return;
    const gen = ++previewGen;
    const pv = $("#dbtPrev", root), btn = $("#dbtPrune", root);
    pv.innerHTML = '<span class="dim">preview: counting…</span>';
    btn.disabled = true; btn.dataset.armed = "";
    try {
      const r = await Bridge.request("db.prune", params(true), 60000);
      if (gen !== previewGen) return;
      const d = r.result;
      if (!d || !d.ok) { pv.innerHTML = `<span class="dbt-err">${esc(d?.err || "preview failed")}</span>`; return; }
      const kids = Object.entries(d.childDeleted || {}).filter(([, v]) => v > 0)
        .map(([k, v]) => `${k.replace(/_/g, " ")} ${v.toLocaleString()}`).join(" · ");
      pv.innerHTML = "";
      pv.append(el("span", "",
        `will delete ${d.msgDeleted.toLocaleString()} messages ≈ ${fmtB(d.payloadFreed)}` +
        (d.sessionsTouched ? ` across ${d.sessionsTouched} session${d.sessionsTouched > 1 ? "s" : ""}` : "") +
        (kids ? ` · also: ${kids}` : "") +
        (d.protectedCount ? ` · ${d.protectedCount} protected` : "")));
      btn.disabled = d.msgDeleted === 0 && !(d.childDeleted && Object.values(d.childDeleted).some(v => v > 0));
    } catch (e) {
      if (gen === previewGen) pv.innerHTML = `<span class="dbt-err">preview: ${esc(e.message)}</span>`;
    }
  }

  async function onPrune() {
    const btn = $("#dbtPrune", root);
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "Click again to confirm";
      btn.classList.add("armed");
      setTimeout(() => { if (btn.dataset.armed === "1") { btn.dataset.armed = ""; btn.textContent = "Prune"; btn.classList.remove("armed"); } }, 4000);
      return;
    }
    busy = true;
    btn.disabled = true; btn.dataset.armed = ""; btn.textContent = "Prune"; btn.classList.remove("armed");
    const bz = $("#dbtBusy", root); bz.classList.remove("hidden");
    $("#dbtBusyTxt", root).textContent = $("#dbtBackup", root).checked ? "backing up, then pruning…" : "pruning…";
    try {
      const r = await Bridge.request("db.prune", params(false), 600000);
      const d = r.result;
      if (d?.ok) {
        const sizeNote = d.vacuumed || d.sizeAfter
          ? ` · file ${fmtB(d.sizeBefore)} → ${fmtB(d.sizeAfter)}` : "";
        toast(`pruned ${d.msgDeleted.toLocaleString()} messages (${fmtB(d.payloadFreed)})${sizeNote}` +
          (d.vacuumErr ? ` — vacuum: ${d.vacuumErr}` : ""));
        if (d.backup) toast("backup: " + d.backup);
      } else toast("prune failed: " + (d?.err || "?"), true);
    } catch (e) { toast("prune: " + e.message, true); }
    busy = false;
    bz.classList.add("hidden");
    refresh();
    try { Bridge.send({ kind: "memory" }); } catch { }
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && root && !root.classList.contains("hidden") && !(e.target && e.target.closest && e.target.closest("input,textarea,select"))) close();
  });

  return { open, close };
})();
