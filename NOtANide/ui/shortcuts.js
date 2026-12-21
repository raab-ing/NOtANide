// shortcuts.js — Ctrl+/ overlay listing every keybinding (Devin's /shortcuts
// equivalent). Static table; rebinding is a future step.
"use strict";

const Shortcuts = (() => {
  const GROUPS = [
    ["Composer (Devin parity)", [
      ["Enter", "send · mid-turn = steer"],
      ["Ctrl+Enter", "queue for the agent"],
      ["Shift+Enter · Alt+Enter · Ctrl+J", "newline"],
      ["Esc", "cancel running turn · exit bash mode"],
      ["Ctrl+C", "clear draft · empty draft → cancel turn"],
      ["Ctrl+D", "empty input → close pane"],
      ["↑ / ↓", "prompt history recall"],
      ["Ctrl+R", "fuzzy prompt history picker"],
      ["Ctrl+G", "expanded composer"],
      ["Ctrl+V · Shift+Insert", "paste (images attach)"],
      ["! (empty input)", "bash mode — run a shell command"],
      ["@", "file autocomplete in cwd"],
    ]],
    ["Modes & model", [
      ["Shift+Tab", "cycle permission modes"],
      ["Alt+T", "cycle thinking level"],
    ]],
    ["App (ours)", [
      ["Ctrl+N", "new session"],
      ["Ctrl+W", "close focused pane"],
      ["Ctrl+Tab / Ctrl+Shift+Tab", "next / previous pane"],
      ["Ctrl+B", "toggle sidebar"],
      ["Ctrl+`", "ACP console drawer"],
      ["Ctrl+Shift+D", "database tools"],
      ["Ctrl+/", "this list"],
      ["Right-click session", "open · new pane · pin · color · archive · delete"],
    ]],
  ];

  let root;
  function open() {
    if (!root) {
      root = el("div"); root.className = "dbtools hidden";
      let html = `<div class="dbt-back"></div><div class="dbt-panel" style="width:min(520px,92vw)">
        <div class="dbt-head"><span class="dbt-title">Keyboard shortcuts</span>
        <span class="dbt-path">Devin-parity composer keys + app keys</span>
        <button class="dbt-x" id="scX">${I('x')}</button></div>`;
      for (const [g, rows] of GROUPS) {
        html += `<div class="dbt-sec">${g}</div><div class="dbt-twrap"><table class="dbt-t">`;
        for (const [k, d] of rows)
          html += `<tr><td class="t" style="white-space:nowrap;font-family:var(--mono)">${esc(k)}</td><td>${esc(d)}</td></tr>`;
        html += `</table></div>`;
      }
      html += `</div>`;
      root.innerHTML = html;
      document.body.appendChild(root);
      $(".dbt-back", root).onclick = () => root.classList.add("hidden");
      $("#scX", root).onclick = () => root.classList.add("hidden");
      root.addEventListener("keydown", e => { if (e.key === "Escape") root.classList.add("hidden"); });
    }
    showOverlay(root);
  }
  return { open };
})();
