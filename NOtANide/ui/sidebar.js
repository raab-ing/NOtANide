// sidebar.js — session list from Devin's sessions.db (via C#), grouped like
// the IDE: open/working first, then recency. Right-click for session ops.
"use strict";

const Sidebar = {
  rows: [],
  filter: "",
  _refreshT: 0,

  init() {
    $("#newSessionBtn").onclick = () => App.newSession();
    $("#sbAddBtn").onclick = () => App.newSession();
    $("#sbFolderBtn").onclick = e => App.newFolder(e.currentTarget);
    $("#sbFiltBtn").onclick = e => Filters.menu(e.currentTarget);
    App.applyCompact?.();
    // right-click on empty list space → list-level options
    $("#sbList").oncontextmenu = e => {
      if (e.target.closest(".sb-item,.sb-group")) return;
      e.preventDefault();
      CtxMenu.show(e.clientX, e.clientY, [
        { label: "Compact list", checked: () => !!App.compactList,
          onClick: () => { App.compactList = !App.compactList; App.applyCompact(); App.saveSoon(); } },
      ]);
    };
    Filters.markChip();
    setInterval(() => this.refresh(), 3000);
    this.refresh();
  },

  refreshSoon() { clearTimeout(this._refreshT); this._refreshT = setTimeout(() => this.refresh(), 1200); },

  async refresh() {
    jlog("sidebar refresh → db.sessions");
    const r = await Bridge.request("db.sessions").catch(e => ({ err: String(e) }));
    jlog("db.sessions ← " + JSON.stringify(r).slice(0, 400));
    if (!r) return;
    if (r.err && !this._errShown) { this._errShown = true; toast("sessions.db: " + r.err, true); }
    this.rows = r.rows || [];
    this.ghosts = r.ghosts || [];        // archived entries w/ no sessions.db row
    this.folders = r.folders || [];      // Devin's localFolderDirectory
    this.render();
  },

  noteAttached() { this.refreshSoon(); },

  render() {
    const list = $("#sbList");
    list.innerHTML = "";
    const f = this.filter.trim().toLowerCase();
    const match = r => !f || (r.title || "").toLowerCase().includes(f) || (r.dir || "").toLowerCase().includes(f);
    // archived = Devin's annotation store OR our legacy hidden flag
    const isArch = r => r.hidden || r.annArchived;
    const rows = this.rows.filter(r => !isArch(r) && match(r));
    const archived = this.rows.filter(r => isArch(r) && match(r));
    const ghosts = (this.ghosts || []).filter(g =>
      !f || g.id.toLowerCase().includes(f) || (g.title || "").toLowerCase().includes(f));

    const openSids = new Set(Object.values(App.panes).map(p => p.sessionId).filter(Boolean));
    const specOk = Filters.predicate(openSids);   // active filter (builtin/custom)
    const rowsF = rows.filter(specOk);
    const archivedF = archived.filter(specOk);
    // folder/parent come from Devin's annotation store via the row fields;
    // App.* maps hold not-yet-persisted sessions (fresh children).
    const fo = {}, parents = {};
    for (const r of this.rows) { if (r.folder) fo[r.id] = r.folder; if (r.parent) parents[r.id] = r.parent; }
    for (const [k, v] of Object.entries(App.folderOf || {})) if (!(k in fo)) fo[k] = v;
    for (const [k, v] of Object.entries(App.parents || {})) if (!(k in parents)) parents[k] = v;
    const paneN = Object.keys(App.panes).length;

    // nest child sessions directly under their parent (within a group)
    const nest = items => {
      const inSet = new Set(items.map(r => r.id));
      const kids = new Map();
      for (const r of items) {
        const p = parents[r.id];
        if (p && p !== r.id && inSet.has(p)) (kids.get(p) || kids.set(p, []).get(p)).push(r);
      }
      const out = [];
      const emit = (r, depth) => {
        r._depth = depth; out.push(r);
        for (const k of kids.get(r.id) || []) emit(k, depth + 1);
      };
      for (const r of items)
        if (!(parents[r.id] && inSet.has(parents[r.id]))) emit(r, 0);
      return out;
    };

    const mkItem = r => {
      const it = el("div", "sb-item" + (r._depth ? " sb-child" : ""));
      it.dataset.sid = r.id;
      it.tabIndex = 0;
      it.setAttribute("role", "button");
      if (r._depth) it.style.setProperty("--ind", r._depth);
      const open = openSids.has(r.id);
      const gi = open ? Layout.leafIndex(r.id) : -1;
      const status = r.locked && !open
          ? (r.lockPidAlive === true ? `in use${r.lockPid ? " · pid " + r.lockPid : ""}`
             : "stale lock — opens normally")
        : open ? (paneN > 1 && gi >= 0 ? `grouped · pane ${gi + 1}` : "open") :
        r.lastActivity > (Date.now() / 1000 - 300) ? "Working" : ago(r.lastActivity);
      // filled amber = live foreign lock (read-only view only);
      // hollow ring = stale lock (owner dead — opens normally)
      const dotCls = open ? "live" : r.locked
        ? (r.lockPidAlive === false ? "stale" : "locked") : "";
      const c = (App.colors || {})[r.id];
      if (c) { it.classList.add("has-c"); it.style.setProperty("--sc", c); }
      const kids = Object.values(parents).filter(p => p === r.id).length;
      it.innerHTML =
        `<div class="t"><span class="dot ${dotCls}"${c ? ` style="background:${c};box-shadow:none"` : ""}></span><span class="nm">${esc(r.title || baseName(r.dir) || r.id)}</span>` +
        (r.done ? `<span class="done" title="Marked done">✓</span>` : "") +
        (kids ? `<span class="kids" title="${kids} child session${kids > 1 ? "s" : ""}">${kids}⤷</span>` : "") +
        (open && paneN > 1 ? `<span class="grp" title="Docked in pane ${gi + 1} — drag to rearrange">⧉${gi + 1}</span>` : "") +
        `</div>` +
        `<div class="s">${esc(status)}</div>`;
      if (App.paneBySid[r.id]) it.classList.add("open");
      if (open && paneN > 1) it.classList.add("grouped");
      it.draggable = true;
      it.title = "Click to open · drag onto a pane to add it to the group";
      it.addEventListener("dragstart", e => {
        App._d0 = { x: e.clientX, y: e.clientY };
        e.dataTransfer.setData("application/x-ds-session",
          JSON.stringify({ id: r.id, dir: r.dir, title: r.title }));
        e.dataTransfer.effectAllowed = "copy";
        document.body.classList.add("ds-drag");
      });
      it.addEventListener("dragend", () => document.body.classList.remove("ds-drag"));
      it.onclick = () => App.openSession(r);
      it.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); App.openSession(r); }
        else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); this.ctx(e, r); }
      };
      it.oncontextmenu = e => { e.preventDefault(); this.ctx(e, r); };
      r._node = it;
      return it;
    };

    const mkGroup = (name, items, startClosed, folder) => {
      if (!items.length && !folder) return;
      const closed0 = folder ? !!(App.folders?.[folder]?.collapsed)
                             : (App.sbGroups?.[name] ?? startClosed);
      const g = el("div", "sb-group" + (folder ? " sb-folder" : "") + (closed0 ? " closed" : ""));
      g.innerHTML = `<span class="cg">▾</span>` +
        (folder ? `<span class="fi">🗀</span>` : "") +
        `<span>${esc(name)}</span>`;
      const cnt = el("span", "n", String(items.length));
      g.appendChild(cnt);
      const apply = () => {
        for (const sib of items) sib._node.classList.toggle("hidden", g.classList.contains("closed"));
      };
      g.onclick = () => {
        g.classList.toggle("closed");
        const cl = g.classList.contains("closed");
        if (folder && App.folders?.[folder]) App.folders[folder].collapsed = cl;
        else if (!folder) (App.sbGroups ||= {})[name] = cl;
        App.saveSoon();
        apply();
      };
      if (folder) {
        // drop a session onto the header → move it into the folder
        g.addEventListener("dragover", e => {
          if (e.dataTransfer.types.includes("application/x-ds-session")) { e.preventDefault(); g.classList.add("drop"); }
        });
        g.addEventListener("dragleave", () => g.classList.remove("drop"));
        g.addEventListener("drop", e => {
          e.preventDefault(); g.classList.remove("drop");
          try { const d = JSON.parse(e.dataTransfer.getData("application/x-ds-session")); if (d.id) App.moveToFolder(d.id, folder); } catch { }
        });
        g.oncontextmenu = e => {
          e.preventDefault();
          CtxMenu.show(e.clientX, e.clientY, [
            { label: "New session in folder", onClick: () => App.newSession(null, null, { folder }) },
            { sep: true },
            { label: "Rename folder…", onClick: () => App.renameFolder(folder, CtxMenu.at()) },
            { label: "Delete folder", danger: true, onClick: () => App.deleteFolder(folder) },
          ]);
        };
      }
      list.appendChild(g);
      for (const r of nest(items)) list.appendChild(mkItem(r));
    };

    // group precedence: pinned > foldered > working > recent
    const pinned = [], working = [], foldered = {}, recent = [];
    for (const r of rowsF) {
      if ((App.pins || new Set()).has(r.id)) { pinned.push(r); continue; }
      const fold = fo[r.id];
      if (fold) { (foldered[fold] ||= []).push(r); continue; }
      if (openSids.has(r.id) || r.locked) working.push(r);
      else recent.push(r);
    }

    // folder order: IDE directory ∪ our collapse-state ∪ folders on rows
    const folderNames = [...new Set([
      ...(this.folders || []), ...Object.keys(App.folders || {}),
      ...Object.values(fo)])].filter(Boolean);

    mkGroup("Pinned", pinned);
    mkGroup("In use", working);
    for (const name of folderNames)
      mkGroup(name, foldered[name] || [], false, name);
    mkGroup("Recent", recent.slice(0, 60));
    mkGroup("Archived", archivedF.slice(0, 200), true);
    // Devin ghosts: annotated-archived sessions with no sessions.db row —
    // listed for completeness; transcripts are gone, nothing to open.
    for (const g of ghosts) {
      const it = el("div", "sb-item ghost");
      it.dataset.sid = g.id;
      it.innerHTML = `<div class="t"><span class="dot"></span><span class="nm">${esc(g.title || g.id)}</span></div>` +
        `<div class="s">archived — transcript removed</div>`;
      it.title = "Archived in Devin — its transcript was deleted, nothing to reopen";
      it.oncontextmenu = e => {
        e.preventDefault();
        CtxMenu.show(e.clientX, e.clientY, [
          { label: "Unarchive", onClick: async () => { await App.annotate(g.id, { archived: false }); Sidebar.refreshSoon(); } },
        ]);
      };
      list.appendChild(it);
    }
    applyGroups();
    function applyGroups() {
      for (const g of list.querySelectorAll(".sb-group.closed")) {
        let n = g.nextElementSibling;
        while (n && !n.classList.contains("sb-group")) { n.classList.add("hidden"); n = n.nextElementSibling; }
      }
    }
    App.renderEmpty?.();

    // one-shot coach mark: what the amber dots mean
    if (!Hints.seen("locks")) {
      const dot = list.querySelector(".sb-item .dot.locked");
      if (dot) Hints.show("locks", dot.closest(".sb-item"), {
        title: "Session locks",
        text: "Amber = live in another app (read-only view). Hollow ring = stale lock — opens normally.",
        place: "down",
      });
    }
  },

  ctx(e, r) {
    if (r.ghost) {
      CtxMenu.show(e.clientX, e.clientY, [
        { label: "Unarchive", onClick: () => App.annotate(r.id, { archived: false }) },
      ]);
      return;
    }
    const pinned = (App.pins || new Set()).has(r.id);
    const fold = r.folder || (App.folderOf || {})[r.id];
    const par = r.parent || (App.parents || {})[r.id];
    const kidRows = this.rows.filter(x => (x.parent || (App.parents || {})[x.id]) === r.id);

    // Devin parity: session menu → folder submenu (folders + new + remove)
    const folderNames = [...new Set([
      ...(this.folders || []), ...Object.keys(App.folders || {}),
      ...this.rows.map(x => x.folder).filter(Boolean)])];
    const folderSub = [
      ...folderNames.map(n => ({
        label: n + (fold === n ? "  ✓" : ""),
        onClick: () => App.moveToFolder(r.id, n),
      })),
      ...(folderNames.length ? [{ sep: true }] : []),
      { label: "New folder…", onClick: () => App.newFolder(CtxMenu.at(), n => App.moveToFolder(r.id, n)) },
      ...(fold ? [{ label: "Remove from folder", onClick: () => App.moveToFolder(r.id, null) }] : []),
    ];

    const items = [
      { label: "Open", onClick: () => App.openSession(r) },
      { label: "Open in new pane", onClick: () =>
          App.openPane({ sessionId: r.id, cwd: r.dir, title: r.title, forcePane: true }) },
      { sep: true },
      { label: "Rename…", onClick: () => App.renameSession(r, CtxMenu.at()) },
      { label: pinned ? "Unpin" : "Pin", onClick: () => App.togglePin(r.id) },
      { label: "Move to folder", sub: folderSub },
      { palette: App.COLORS, current: (App.colors || {})[r.id],
        onPick: c => App.setColor(r.id, c) },
      { sep: true },
      { label: "New child session", onClick: () => App.newChild(r) },
      ...(par ? [{ label: "View parent session", onClick: () => {
        const p = Sidebar.rows.find(x => x.id === par);
        p ? App.openSession(p) : toast("Parent session no longer in list", true);
      } }] : []),
      ...(kidRows.length ? [{ label: `Child sessions (${kidRows.length})`, sub: kidRows.map(k => ({
        label: k.title || baseName(k.dir) || k.id,
        onClick: () => App.openSession(k),
      })) }] : []),
      { sep: true },
      { label: "Compact list", checked: () => !!App.compactList,
        onClick: () => { App.compactList = !App.compactList; App.applyCompact(); App.saveSoon(); } },
      { sep: true },
      { label: r.done ? "Mark not done" : "Mark done",
        onClick: () => App.annotate(r.id, { done: !r.done }) },
      { label: (r.hidden || r.annArchived) ? "Unarchive" : "Archive",
        onClick: () => App.setArchived(r, !(r.hidden || r.annArchived)) },
      { sep: true },
      { label: "Delete session", danger: true, onClick: () => App.deleteSession(r) },
    ];
    CtxMenu.show(e.clientX, e.clientY, items);
  },
};

// ---------- shared popup/menu helpers ----------

const Popup = {
  show(anchor, items) { this._open(anchor, items); },
  showSearch(anchor, title, items) { this._open(anchor, items, title); },

  prompt(anchor, title, cb) {
    this._open(anchor, [{ input: true, placeholder: title, onEnter: v => cb(v) }]);
  },

  _open(anchor, items, searchTitle) {
    const pop = $("#popup");
    if (!pop.classList.contains("hidden") && this._anchor === anchor) {
      this.hide();
      return;
    }
    pop.innerHTML = "";
    Popup._navIdx = -1;
    this._anchor = anchor;
    const rect = anchor.getBoundingClientRect();
    if (searchTitle) {
      const inp = el("input", "search");
      inp.placeholder = "Search " + searchTitle.toLowerCase() + "…";
      pop.appendChild(inp);
      inp.oninput = () => {
        const q = inp.value.toLowerCase();
        $$(".mi", body).forEach(mi =>
          mi.classList.toggle("hidden", q && !mi.dataset.t.toLowerCase().includes(q)));
        Popup._navIdx = -1;
      };
      inp.onkeydown = ev => {
        if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp" && ev.key !== "Enter") return;
        ev.preventDefault();
        const vis = $$(".mi", body).filter(mi => !mi.classList.contains("hidden"));
        if (!vis.length) return;
        if (ev.key === "Enter") {
          (vis[Math.max(0, Popup._navIdx)] || vis[0]).click();
          return;
        }
        let n = Popup._navIdx + (ev.key === "ArrowDown" ? 1 : -1);
        if (n >= vis.length) n = -1;
        if (n < -1) n = vis.length - 1;
        Popup._navIdx = n;
        vis.forEach((mi, i) => mi.classList.toggle("on", i === Popup._navIdx));
        if (Popup._navIdx >= 0) vis[Popup._navIdx].scrollIntoView({ block: "nearest" });
      };
      var body = el("div");
      pop.appendChild(body);
      setTimeout(() => inp.focus(), 0);
    } else {
      var body = pop;
    }
    let n = 0;
    for (const it of items) {
      if (it.sep) { body.appendChild(el("div", "sep")); continue; }
      if (it.header) { body.appendChild(el("div", "ph", it.header)); continue; }
      if (it.input) {
        const inp = el("input", "search");
        inp.placeholder = it.placeholder || "";
        inp.value = it.value || "";
        inp.onkeydown = ev => { if (ev.key === "Enter") { this.hide(); it.onEnter(inp.value.trim()); } };
        body.appendChild(inp);
        setTimeout(() => inp.focus(), 0);
        continue;
      }
      const mi = el("button", "mi");
      mi.style.setProperty("--pd", Math.min(n++ * 0.016, 0.09) + "s");
      mi.dataset.t = it.label || "";
      const ck = typeof it.checked === "function" ? it.checked() : it.checked;
      mi.innerHTML = `<span>${esc(it.label || "")}</span>` +
        (it.desc ? `<span class="d">${esc(it.desc)}</span>` : "") +
        (ck ? `<span class="ck">✓</span>` : "");
      mi.onclick = () => { this.hide(); it.onClick && it.onClick(); };
      body.appendChild(mi);
    }
    pop.classList.remove("hidden");
    // Position below anchor, flip above when clipped — all math in VIEWPORT
    // px (rect/innerHeight are viewport units; offsetWidth and style.left
    // are zoom-space units at body.zoom≠1 — convert only at assignment).
    const z = App._zoom || 1;
    const pw = pop.offsetWidth * z, ph = pop.offsetHeight * z;
    let x = rect.left, y = rect.bottom + 4;
    if (x + pw > window.innerWidth - 8) x = Math.max(8, window.innerWidth - pw - 8);
    if (y + ph > window.innerHeight - 8) y = Math.max(8, rect.top - ph - 4);
    // cap pathological menus (the model list is ~112 rows) with in-popup scroll
    pop.style.maxHeight = (window.innerHeight - 16) / z + "px";
    pop.style.overflowY = "auto";
    pop.style.left = x / z + "px";
    pop.style.top = y / z + "px";
    // Tab cycles the popup's own focusable items — focus never escapes
    pop.addEventListener("keydown", ev => {
      if (ev.key !== "Tab") return;
      ev.preventDefault();
      const focusable = $$(".mi,.search", pop).filter(x => !x.classList.contains("hidden"));
      if (!focusable.length) return;
      const i = focusable.indexOf(document.activeElement);
      const next = focusable[(i + (ev.shiftKey ? -1 : 1) + focusable.length) % focusable.length];
      next.focus();
    });
    this._esc = ev => {
      const onAnchor = this._anchor && this._anchor.contains(ev.target);
      if (ev.key === "Escape" || (!pop.contains(ev.target) && !onAnchor)) this.hide();
    };
    setTimeout(() => {
      document.addEventListener("mousedown", this._esc, { once: false });
      document.addEventListener("keydown", this._esc, { once: true });
    }, 0);
  },

  hide() {
    $("#popup").classList.add("hidden");
    this._anchor = null;
    document.removeEventListener("mousedown", this._esc);
  },
};

const CtxMenu = {
  _x: 0, _y: 0,

  // Ghost anchor at the last menu position — Popup.prompt needs an element
  // to hang on, and ctx-menu actions (Rename…) fire after the menu closes.
  at() {
    const d = document.createElement("div");
    d.style.cssText = `position:fixed;left:${this._x}px;top:${this._y}px;width:2px;height:2px;pointer-events:none`;
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 30000);
    return d;
  },

  show(x, y, items) {
    this._x = x; this._y = y;
    this.hideSub();
    const m = $("#ctxmenu");
    m.innerHTML = "";
    this._build(items, m);
    m.classList.remove("hidden");
    const z = App._zoom || 1;
    const mw = m.offsetWidth * z, mh = m.offsetHeight * z;
    m.style.left = Math.max(8, Math.min(x, window.innerWidth - mw - 8)) / z + "px";
    m.style.top = Math.max(8, Math.min(y, window.innerHeight - mh - 8)) / z + "px";
    setTimeout(() => document.addEventListener("mousedown", this._h = ev => {
      if (!m.contains(ev.target) && !(this._sub && this._sub.contains(ev.target))) this.hide();
    }), 0);
  },

  _build(items, host) {
    for (const it of items) {
      if (it.sep) { host.appendChild(el("div", "sep")); continue; }
      if (it.palette) {
        const row = el("div", "mi palette");
        row.appendChild(el("span", "dim", "Color"));
        for (const c of it.palette) {
          const d = el("button", "sw" + (it.current === c ? " on" : ""));
          d.style.background = c; d.title = c;
          d.onclick = () => { this.hide(); it.onPick && it.onPick(c); };
          row.appendChild(d);
        }
        const none = el("button", "sw none", "×");
        none.title = "Clear color";
        none.onclick = () => { this.hide(); it.onPick && it.onPick(null); };
        row.appendChild(none);
        host.appendChild(row);
        continue;
      }
      const mi = el("button", "mi" + (it.sub ? " has-sub" : ""), it.label);
      if (it.danger) mi.style.color = "var(--red)";
      if (it.sub) {
        mi.appendChild(el("span", "chev", "▸"));
        let leaveT = 0;
        mi.addEventListener("mouseenter", () => { clearTimeout(leaveT); this.showSub(mi, it.sub); });
        mi.addEventListener("mouseleave", () => { leaveT = setTimeout(() => this.hideSub(), 160); });
        mi.onclick = () => this.showSub(mi, it.sub);
      } else {
        mi.onclick = () => { this.hide(); it.onClick && it.onClick(); };
      }
      host.appendChild(mi);
    }
  },

  // Second-level panel — a sibling float (the main menu's overflow:auto
  // would clip an inline absolute child).
  showSub(mi, items) {
    this.hideSub();
    const sub = this._sub = el("div", "", "");
    sub.id = "ctxsub";
    this._build(items, sub);
    document.body.appendChild(sub);
    const z = App._zoom || 1;
    const rect = mi.getBoundingClientRect();
    const sw = sub.offsetWidth * z, sh = sub.offsetHeight * z;
    let x = rect.right - 4, y = rect.top - 4;
    if (x + sw > window.innerWidth - 8) x = Math.max(8, rect.left - sw + 4);
    if (y + sh > window.innerHeight - 8) y = Math.max(8, window.innerHeight - sh - 8);
    sub.style.left = x / z + "px";
    sub.style.top = y / z + "px";
    sub.classList.add("float");
    let leaveT = 0;
    sub.addEventListener("mouseenter", () => clearTimeout(leaveT));
    sub.addEventListener("mouseleave", () => { leaveT = setTimeout(() => this.hideSub(), 160); });
  },
  hideSub() { this._sub?.remove(); this._sub = null; },

  hide() {
    $("#ctxmenu").classList.add("hidden");
    this.hideSub();
    document.removeEventListener("mousedown", this._h);
  },
};
