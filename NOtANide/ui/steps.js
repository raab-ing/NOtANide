// steps.js — revert/fork step timeline. Opens from the pane ⋯ menu or
// /steps. revert/listSteps gives each prompt/question step a
// revertTargetNodeId + forkTargetNodeId; preview shows the file diff the
// rewind would apply before execute commits it.
(function () {
  let root = null, sess = null, steps = [];

  const KIND_ICON = { prompt: I("keyboard"), questionAnswer: I("ask") };

  function open(s) {
    sess = s;
    if (!root) build();
    showOverlay(root);
    refresh();
  }
  function close() { if (root) root.classList.add("hidden"); }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel steps-panel" role="dialog" aria-label="Session steps">
        <div class="dbt-head">
          <span class="dbt-title">Steps — rewind or fork</span>
          <span class="dbt-path" id="stpSess"></span>
          <button class="dbt-x" title="Close">${I('x')}</button>
        </div>
        <div class="dbt-note" style="margin:0 0 8px">
          Rewind returns the conversation and files to just before a step.
          Fork copies history up to a step into a new session.</div>
        <div class="stp-list" id="stpList"></div>
      </div>`;
    document.body.appendChild(root);
    $(".dbt-back", root).onclick = close;
    $(".dbt-x", root).onclick = close;
    root.addEventListener("keydown", e => { if (e.key === "Escape") close(); });
  }

  async function refresh() {
    const list = $("#stpList", root);
    if (!sess?.sessionId) { list.innerHTML = `<div class="stp-empty">no session</div>`; return; }
    $("#stpSess", root).textContent = sess.sessionId;
    list.innerHTML = `<div class="stp-empty">loading…</div>`;
    let r;
    try { r = await sess.conn.call("_cognition.ai/revert/listSteps", { sessionId: sess.sessionId }); }
    catch (e) { list.innerHTML = `<div class="stp-empty">steps unavailable — ${esc(String(e.message || e))}</div>`; return; }
    steps = r?.steps || [];
    if (!steps.length) { list.innerHTML = `<div class="stp-empty">no rewindable steps yet — steps appear after prompts run</div>`; return; }
    list.innerHTML = "";
    for (const st of [...steps].reverse()) list.appendChild(row(st));
  }

  function row(st) {
    const r = el("div", "stp-row");
    r.innerHTML = `
      <span class="stp-n">#${st.stepNumber}</span>
      <span class="stp-k" title="${esc(st.kind)}">${KIND_ICON[st.kind] || I("dot")}</span>
      <span class="stp-sum" title="${esc(st.summary || "")}">${esc(st.summary || "(no summary)")}</span>
      <button class="stp-b prev">Preview</button>
      <button class="stp-b fork">Fork</button>
      <button class="stp-b rew btn-danger">Rewind</button>`;
    const det = el("div", "stp-det hidden");
    r.appendChild(det);
    $(".prev", r).onclick = async e => {
      e.stopPropagation();
      if (!det.classList.contains("hidden")) { det.classList.add("hidden"); return; }
      det.classList.remove("hidden");
      det.innerHTML = `<div class="stp-empty">previewing…</div>`;
      let p;
      try { p = await sess.conn.call("_cognition.ai/revert/preview", { sessionId: sess.sessionId, stepId: st.stepId }); }
      catch (e2) { det.innerHTML = `<div class="stp-empty">preview failed — ${esc(String(e2.message || e2))}</div>`; return; }
      paintPreview(det, p);
    };
    $(".fork", r).onclick = e => {
      e.stopPropagation();
      Popup.confirm(e.currentTarget, {
        title: `Fork a new session at step #${st.stepNumber}?`,
        body: `Copies history up to “${(st.summary || "").slice(0, 80)}” into a fresh session.`,
        ok: "Fork",
      }, async () => {
        let f;
        try { f = await sess.conn.call("_cognition.ai/revert/forkFromStep", { sessionId: sess.sessionId, stepId: st.stepId }); }
        catch (e2) { toast("fork failed: " + (e2.message || e2)); return; }
        const nid = f?.sessionId || f?.newSessionId;
        close();
        if (nid) App.openPane({ sessionId: nid, cwd: sess.cwd });
        else toast("fork returned no session");
      });
    };
    $(".rew", r).onclick = e => {
      e.stopPropagation();
      Popup.confirm(e.currentTarget, {
        title: `Rewind to just before step #${st.stepNumber}?`,
        body: "The conversation and affected files return to that point. Later steps are dropped.",
        ok: "Rewind",
      }, async () => {
        try { await sess.conn.call("_cognition.ai/revert/execute", { sessionId: sess.sessionId, stepId: st.stepId }); }
        catch (e2) { toast("rewind failed: " + (e2.message || e2)); return; }
        close();
        sess.sysLine?.("rewound to before step " + st.stepNumber);
      });
    };
    return r;
  }

  function paintPreview(det, p) {
    det.innerHTML = "";
    const fa = p?.fileActions || [];
    const iw = p?.irreversibleWarnings || [];
    if (!fa.length && !iw.length) { det.innerHTML = `<div class="stp-empty">no file changes — conversation only</div>`; return; }
    for (const a of fa) {
      const k = a.kind?.type || "?";
      const ds = a.diffStats || {};
      const row = el("div", "stp-fa");
      row.innerHTML = `<span class="stp-k2 ${esc(k)}">${esc(k)}</span>
        <span class="stp-path" title="${esc(a.path || "")}">${esc((a.path || "").split(/[\\/]/).pop())}</span>
        <span class="stp-delta"><span class="ins">+${ds.insertions || 0}</span> <span class="del">−${ds.deletions || 0}</span></span>`;
      det.appendChild(row);
    }
    for (const w of iw) {
      const row = el("div", "stp-warn");
      row.innerHTML = `${I('warn')} ${esc(w.toolName || "tool")}: ${esc(String(w.description || "").slice(0, 140))}`;
      det.appendChild(row);
    }
  }

  // stepsUpdated while the panel is open → live refresh
  window.Steps = { open, close, refresh: () => { if (root && !root.classList.contains("hidden")) refresh(); } };
})();
