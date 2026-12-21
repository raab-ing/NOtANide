// filters.js — sidebar session filters. Built-ins (Active 24h, In use) plus
// user-defined custom filters: a named set of conditions ANDed together,
// built in a settings-panel overlay (gear/dbtools pattern). Active filter id
// persists as state.sbSpec; custom defs persist as state.filters.
"use strict";

const Filters = (() => {

  // ---------- active selection ----------
  // App.sbSpec: null | {kind:'active24'|'inuse'} | {kind:'custom', id}
  function active() { return App.sbSpec || null; }
  function set(spec) {
    App.sbSpec = spec; App.saveSoon();
    Sidebar.render(); markChip();
  }
  function markChip() {
    const elc = $("#sbFiltName");
    if (!elc) return;
    const s = active();
    elc.textContent = !s ? "" : s.kind === "active24" ? "· active 24h"
      : s.kind === "inuse" ? "· in use"
      : "· " + (byId(s.id)?.name || "custom");
    elc.style.display = s ? "" : "none";
  }

  function byId(id) { return (App.filters || []).find(f => f.id === id); }

  // ---------- evaluation ----------
  function openSids() { return new Set(Object.values(App.panes).map(p => p.sessionId).filter(Boolean)); }

  function statusOf(r, open) {
    if (open.has(r.id)) return "open";
    if (r.locked) return r.lockPidAlive === false ? "stale" : "in use";
    return "idle";
  }

  // one condition row: {field, op, val}
  function test(r, c, open) {
    const title = (r.title || baseName(r.dir) || "").toLowerCase();
    const dir = (r.dir || "").toLowerCase();
    const model = (r.model || "").toLowerCase();
    const folder = (r.folder || (App.folderOf || {})[r.id] || "");
    const v = (c.val ?? "").toString().toLowerCase();
    switch (c.field) {
      case "title":   return c.op === "nc" ? !title.includes(v) : c.op === "is" ? title === v : c.op === "isnt" ? title !== v : title.includes(v);
      case "dir":     return c.op === "nc" ? !dir.includes(v) : c.op === "is" ? dir === v : c.op === "isnt" ? dir !== v : dir.includes(v);
      case "model":   return c.op === "isnt" ? model !== v : c.op === "nc" ? !model.includes(v) : model.includes(v) || model === v;
      case "folder":  return c.op === "isnt" ? folder !== c.val : c.op === "set" ? !!folder : c.op === "empty" ? !folder : folder === c.val;
      case "status":  return c.op === "isnt" ? statusOf(r, open) !== c.val : statusOf(r, open) === c.val;
      case "age": {   // val = hours; op "le" within N h, "ge" older than N h
        const h = (Date.now() / 1000 - (r.lastActivity || 0)) / 3600;
        return c.op === "ge" ? h >= (+c.val || 0) : h <= (+c.val || 0);
      }
      case "color":   return c.op === "isnt" ? !(App.colors || {})[r.id] : !!(App.colors || {})[r.id];
      case "pinned":  return c.op === "isnt" ? !(App.pins || new Set()).has(r.id) : (App.pins || new Set()).has(r.id);
      case "done":    return c.op === "isnt" ? !r.done : !!r.done;
      default: return true;
    }
  }

  // spec → predicate over a session row (non-archived list only)
  function predicate(open) {
    const s = active();
    if (!s) return () => true;
    if (s.kind === "active24") return r => (r.lastActivity || 0) > Date.now() / 1000 - 86400;
    if (s.kind === "inuse") return r => open.has(r.id) || r.locked;
    if (s.kind === "custom") {
      const f = byId(s.id);
      return f && f.conds.length ? r => f.conds.every(c => test(r, c, open)) : () => true;
    }
    return () => true;
  }

  // ---------- sidebar menu ----------
  function menu(anchor) {
    const s = active();
    const items = [
      { input: true, placeholder: "Filter sessions by title or folder…", value: Sidebar.filter,
        onEnter: v => { Sidebar.filter = v || ""; Sidebar.render(); } },
      { sep: true },
      { label: "All sessions", checked: () => !s, onClick: () => set(null) },
      { label: "Active — last 24h", checked: () => s?.kind === "active24", onClick: () => set({ kind: "active24" }) },
      { label: "In use / open", checked: () => s?.kind === "inuse", onClick: () => set({ kind: "inuse" }) },
    ];
    const customs = App.filters || [];
    if (customs.length) items.push({ sep: true },
      ...customs.map(f => ({
        label: f.name || "(unnamed)",
        checked: () => s?.kind === "custom" && s.id === f.id,
        onClick: () => set({ kind: "custom", id: f.id }),
      })));
    items.push({ sep: true },
      { label: "Edit custom filters…", onClick: () => open() });
    Popup.show(anchor, items);
  }

  // ---------- builder panel ----------
  const FIELDS = [
    ["title", "Title"], ["dir", "Directory"], ["model", "Model"],
    ["folder", "Folder"], ["status", "Status"], ["age", "Last activity"],
    ["color", "Color coded"], ["pinned", "Pinned"], ["done", "Done"],
  ];
  const OPS = {
    title:  [["c", "contains"], ["nc", "doesn't contain"], ["is", "is"], ["isnt", "isn't"]],
    dir:    [["c", "contains"], ["nc", "doesn't contain"], ["is", "is"], ["isnt", "isn't"]],
    model:  [["c", "contains"], ["is", "is"], ["isnt", "isn't"], ["nc", "doesn't contain"]],
    folder: [["is", "is"], ["isnt", "isn't"], ["set", "is set"], ["empty", "is empty"]],
    status: [["is", "is"], ["isnt", "isn't"]],
    age:    [["le", "within last (h)"], ["ge", "older than (h)"]],
    color:  [["is", "yes"], ["isnt", "no"]],
    pinned: [["is", "yes"], ["isnt", "no"]],
    done:   [["is", "yes"], ["isnt", "no"]],
  };
  const VAL_HINTS = {
    status: () => ["open", "in use", "stale", "idle"],
    folder: () => [...new Set([...(Sidebar.folders || []), ...Object.keys(App.folders || {})])],
    model:  () => Pricing.MODELS.map(m => m[1]),
  };
  const NO_VAL = new Set(["set", "empty"]); // folder ops needing no value
  const FLAG   = new Set(["color", "pinned", "done"]);

  let root;

  function open() {
    if (!root) build();
    showOverlay(root);
    renderPanel();
  }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Custom filters" style="width:min(640px,95vw)">
        <div class="dbt-head"><span class="dbt-title">Custom filters</span>
          <span class="dbt-path">all conditions in a filter must match</span>
          <button class="dbt-refresh" id="fltAdd" title="New filter">+ filter</button>
          <button class="dbt-x">${I('x')}</button></div>
        <div class="dbt-twrap" id="fltList" style="max-height:62vh;padding:6px 12px"></div>
      </div>`;
    document.body.appendChild(root);
    root.querySelector(".dbt-back").onclick = () => root.classList.add("hidden");
    root.querySelector(".dbt-x").onclick = () => root.classList.add("hidden");
    root.querySelector("#fltAdd").onclick = () => {
      (App.filters ||= []).push({ id: "f" + Date.now().toString(36), name: "New filter", conds: [] });
      save(); renderPanel();
    };
  }

  function save() { App.saveSoon(); Sidebar.render(); }

  function renderPanel() {
    const host = root.querySelector("#fltList");
    host.innerHTML = "";
    const fs = App.filters || [];
    if (!fs.length) {
      const nn = el("div", "dbt-note");
      nn.innerHTML = `No custom filters yet — “+ filter” to make one. They show up in the ${I('filter')} sidebar filter menu.`;
      host.appendChild(nn);
    }
    for (const f of fs) {
      const card = el("div", "flt-card");
      // header: name + use + delete
      const hd = el("div", "flt-hd");
      const nm = el("input", "dbt-in flt-name"); nm.value = f.name || "";
      nm.onchange = () => { f.name = nm.value.trim() || f.name; save(); markChip(); };
      const use = el("button", "dbt-badge mcp-open", "use");
      use.title = "Apply this filter to the sidebar";
      use.onclick = () => { set({ kind: "custom", id: f.id }); root.classList.add("hidden"); };
      const del = el("button", "dbt-x flt-del"); del.innerHTML = I("x");
      del.title = "Delete filter";
      del.onclick = () => {
        App.filters = fs.filter(x => x !== f);
        if (App.sbSpec?.kind === "custom" && App.sbSpec.id === f.id) App.sbSpec = null;
        save(); markChip(); renderPanel();
      };
      hd.append(nm, use, del); card.appendChild(hd);
      // conditions
      for (const c of f.conds) card.appendChild(condRow(f, c));
      const add = el("button", "dbt-badge mcp-open flt-add", "+ condition");
      add.onclick = () => { f.conds.push({ field: "age", op: "le", val: "24" }); save(); renderPanel(); };
      card.appendChild(add);
      host.appendChild(card);
    }
  }

  function condRow(f, c) {
    const row = el("div", "flt-cond");
    const fs = el("select", "dbt-in flt-f");
    for (const [v, lab] of FIELDS) fs.appendChild(el("option", "", lab)).value = v;
    fs.value = c.field;
    fs.onchange = () => { c.field = fs.value; c.op = OPS[c.field][0][0]; c.val = defVal(c.field); save(); renderPanel(); };
    const os = el("select", "dbt-in flt-o");
    for (const [v, lab] of OPS[c.field]) os.appendChild(el("option", "", lab)).value = v;
    os.value = c.op;
    os.onchange = () => { c.op = os.value; if (NO_VAL.has(c.op)) c.val = ""; save(); renderPanel(); };
    row.append(fs, os);
    if (!FLAG.has(c.field) && !NO_VAL.has(c.op)) {
      const hints = VAL_HINTS[c.field]?.();
      if (hints && c.field !== "age") {
        const vs = el("select", "dbt-in flt-v");
        vs.appendChild(el("option", "", "—"));
        for (const h of hints) vs.appendChild(el("option", "", h)).value = h;
        vs.value = hints.includes(c.val) ? c.val : "";
        vs.onchange = () => { if (vs.value) { c.val = vs.value; save(); renderPanel(); } };
        const inp = el("input", "dbt-in flt-vi"); inp.value = c.val || ""; inp.placeholder = "value";
        inp.onchange = () => { c.val = inp.value; save(); };
        row.append(vs, inp);
      } else {
        const inp = el("input", "dbt-in flt-vi"); inp.value = c.val || "";
        inp.placeholder = c.field === "age" ? "hours" : "value";
        inp.onchange = () => { c.val = inp.value; save(); };
        row.appendChild(inp);
      }
    }
    const x = el("button", "dbt-x flt-del"); x.innerHTML = I("x");
    x.onclick = () => { f.conds = f.conds.filter(k => k !== c); save(); renderPanel(); };
    row.appendChild(x);
    return row;
  }
  function defVal(field) { return field === "age" ? "24" : field === "status" ? "open" : ""; }

  return { menu, predicate, open, markChip, set, active };
})();
