// menus.js — the app menu (≡) replicating Devin Desktop's menu bar, and
// the gear/settings menu. Sections flatten what used to be a menubar row.
"use strict";

const Menus = {
  HISTORY_OPTS: [
    ["0", "All time"], ["m6", "Last 6 msgs"], ["m12", "Last 12 msgs"],
    ["m25", "Last 25 msgs"], ["m50", "Last 50 msgs"], ["6", "6 hours"],
    ["12", "12 hours"], ["24", "24 hours"], ["48", "2 days"], ["72", "3 days"],
  ],

  init() {
    $("#menuBtn").onclick = e => {
      e.stopPropagation();
      Popup.show(e.currentTarget, [
        { header: "File" },
        { label: "New session…", onClick: () => App.newSession() },
        { label: "Close pane", onClick: () => App.closeFocused() },
        { label: "Exit", onClick: () => Bridge.send({ kind: "exit" }) },
        { header: "Edit" },
        { label: "Copy", onClick: () => document.execCommand("copy") },
        { label: "Paste", onClick: () => App.paste() },
        { header: "View" },
        { label: "Toggle sidebar", onClick: () => App.toggleSidebar() },
        { label: "Split right", onClick: () => App.newSession() },
        { label: "Links open in browser", checked: () => App.linksExternal, onClick: () => App.toggleLinksExternal() },
        { label: "Zoom in", onClick: () => App.zoom(0.1) },
        { label: "Zoom out", onClick: () => App.zoom(-0.1) },
        { label: "Reset zoom", onClick: () => App.zoom(0) },
        { label: "ACP console", onClick: () => App.toggleConsole() },
        { label: "Reload UI", onClick: () => location.reload() },
        { header: "Go" },
        { label: "Next pane", onClick: () => App.cyclePane(1) },
        { label: "Previous pane", onClick: () => App.cyclePane(-1) },
        { header: "Panels" },
        { label: "MCP servers", onClick: () => McpTools.open() },
        { label: "Skills", onClick: () => SkillTools.open() },
        { label: "Subagent profiles", onClick: () => SubTools.open() },
        { label: "Devin CLI", desc: "doctor · plugins · update · migrate", onClick: () => CliTools.open() },
        { header: "Help" },
        { label: "Open NOtANide logs", onClick: () => Bridge.send({ kind: "openLogs" }) },
        { label: "Keyboard shortcuts", desc: "Ctrl+/", onClick: () => Shortcuts.open() },
        { label: "About NOtANide", onClick: () => App.about() },
      ]);
    };
    $("#agentsBtn").onclick = e => {
      const items = [
        { label: "Devin (local)", desc: "devin.exe acp", checked: true },
        { sep: true },
        { label: "Review agent", desc: "--agent-type review", onClick: () => App.newSession("review") },
        { sep: true },
        { label: "Plan session…", desc: "new session in Plan mode", onClick: () => App.newSession(null, "plan") },
        { label: "Ask session…", desc: "new session in Ask mode", onClick: () => App.newSession(null, "ask") },
      ];
      // remote agents live in this picker too — same as Devin's session-create
      // location selector: green hosts are selectable, dead ones are dimmed
      if (Remote.hosts().length)
        items.push({ sep: true }, ...Remote.menuItems(e.currentTarget, "Remote agents"),
          { sep: true }, { label: "Remote hosts…", onClick: () => Remote.manager() });
      Popup.show(e.currentTarget, items);
    };
    $("#tbGear").onclick = e => Menus.gear(e.currentTarget);
  },

  gear(anchor) {
    Popup.show(anchor, [
      { header: App.devinVer || "devin —" },
      { sep: true },
      { label: "History", desc: Menus.histLabel(App.historySel), onClick: () => Menus.histMenu(anchor) },
      { sep: true },
      { label: "Refresh sessions", onClick: () => Sidebar.refresh() },
      { label: "Remote hosts…", desc: `${(App.remoteHosts || []).length} saved — agents over SSH`,
        onClick: () => Remote.manager() },
      { label: "Devin CLI…", desc: "doctor · plugins · rules · update · migrate",
        onClick: () => CliTools.open() },
      { label: "Open NOtANide logs", onClick: () => Bridge.send({ kind: "openLogs" }) },
      { sep: true },
      { label: "Agent pricing…", desc: "per-model $/1M tokens + ACU",
        onClick: () => Pricing.open() },
      { label: "Ambient FX", desc: "glass panels + breathing motion",
        checked: () => App.animFx !== false,
        onClick: () => {
          App.animFx = !(App.animFx !== false);
          App.applyFx(); App.saveSoon();
          toast("Ambient FX " + (App.animFx ? "on" : "off"));
        } },
      { label: "Completion chime", desc: "ding when a background agent finishes",
        checked: () => App.sound !== false,
        onClick: () => {
          App.sound = !(App.sound !== false);
          App.saveSoon();
          if (App.sound) App.chime();
          toast("Completion chime " + (App.sound ? "on" : "off"));
        } },
      { label: "About NOtANide", onClick: () => App.about() },
    ]);
  },

  histLabel(v) {
    const o = Menus.HISTORY_OPTS.find(([val]) => val === v);
    return o ? o[1] : "All time";
  },

  histMenu(anchor) {
    Popup.show(anchor, [
      { label: "← Settings", onClick: () => Menus.gear(anchor) },
      { sep: true },
      { header: "Transcript history on open" },
      ...Menus.HISTORY_OPTS.map(([val, lab]) => ({
        label: lab,
        checked: () => App.historySel === val,
        onClick: () => {
          const sel = $("#historySel");
          sel.value = val;
          sel.dispatchEvent(new Event("change"));
        },
      })),
    ]);
  },

  acuPrompt(anchor) {
    Popup.prompt(anchor,
      "Price per ACU ($) — Devin bills $2.25 pay-as-you-go, $2.00 Teams",
      v => {
        const n = parseFloat(v);
        if (n > 0 && n < 100) {
          App.acuPrice = n;
          App.saveSoon();
          App.renderEmpty();
          toast(`ACU price set to $${n.toFixed(2)}`);
        } else toast("Enter a dollar amount, e.g. 2.25", true);
      });
  },
};
