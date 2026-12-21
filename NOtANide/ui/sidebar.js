// sidebar.js — session list from Devin's sessions.db (via C#), grouped like
// the IDE: open/working first, then recency. Right-click for session ops.
"use strict";

const Sidebar = {
  rows: [],
  filter: "",
  _refreshT: 0,

  init() {
    $("#newSessionBtn").onclick = () => App.newSession();
    $("#newRemoteBtn").onclick = e => this.remoteMenu(e.currentTarget);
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
    // scroll-shadow: flag the sidebar when the list can scroll further
    const lst = $("#sbList");
    const scr = () => $("#sidebar").classList.toggle("more",
      lst.scrollHeight - lst.scrollTop - lst.clientHeight > 8);
    lst.addEventListener("scroll", scr, { passive: true });
    new ResizeObserver(scr).observe(lst);
    setInterval(() => this.refresh(), 3000);
    this.refresh();
  },

  refreshSoon() { clearTimeout(this._refreshT); this._refreshT = setTimeout(() => this.refresh(), 1200); },

  async refresh() {
    if (document.hidden) return;             // no polling while minimized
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

  // Split-button menu — the ▾ beside New session lists every remote host
  // with its live status dot; only green (up + devin) hosts are selectable.
  remoteMenu(anchor) {
    Popup.show(anchor, [...Remote.menuItems(anchor), { sep: true },
      { label: "Remote hosts…", onClick: () => Remote.manager() }]);
  },

  // Everything render() consumes, folded to one string — the 3s poll skips
  // the full DOM rebuild unless something the user can see actually changed
  // (titles, status labels incl. "Xm ago", locks, perms, groups, remotes…).
  _sig() {
    const now = Date.now() / 1000;
    const lab = r => r.lastActivity > now - 300 ? "W" : ago(r.lastActivity);
    const rowSig = r => [r.id, r.title, lab(r), r.locked ? 1 : 0, r.lockPid || 0,
      r.lockPidAlive === false ? "s" : "", r.hidden ? 1 : 0, r.annArchived ? 1 : 0,
      r.done ? 1 : 0, r.folder || "", r.parent || ""].join("~");
    const p = Object.entries(App.panes).map(([id, x]) =>
      id + ":" + (x.sessionId || "") + ":" + (Layout.leafIndex?.(x.sessionId) ?? "") +
      (x.unread ? "u" : "") + (x.pendingPerms?.size || 0)).join(",");
    const rem = (App.remoteHosts || []).map(h => {
      const st = Remote.status?.[h.id];
      return h.id + ":" + (st ? [st.up ? 1 : 0, st.hasDevin ? 1 : 0, st.probing ? 1 : 0, st.at || 0].join("") : "-") +
        ":" + (Remote.sessions?.[h.id] || []).map(rowSig).join(";");
    }).join("|");
    return JSON.stringify({
      r: this.rows.map(rowSig), gh: this.ghosts, fo: this.folders,
      fi: this.filter, o: App.order, co: App.colors,
      fl: App.folderOf, pa: App.parents,
      pi: App.pins ? [...App.pins].sort() : [],
      sg: App.sbGroups, fd: App.folders, cm: App.compactList ? 1 : 0, p, rem,
    });
  },

  render() {
    const list = $("#sbList");
    // the remote arrow only exists while hosts are configured
    const nrb = $("#newRemoteBtn");
    if (nrb) nrb.style.display = (typeof Remote !== "undefined" && Remote.hosts().length) ? "" : "none";
    App.renderEmpty?.();                       // home cards tick even on no-op renders
    const sig = this._sig();
    if (sig === this._lastSig) return;
    this._lastSig = sig;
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
      const pane = App.panes[App.paneBySid[r.id]];
      const nPerm = pane?.pendingPerms?.size || 0;
      it.innerHTML =
        `<div class="t"><span class="dot ${dotCls}"${c ? ` style="background:${c};box-shadow:none"` : ""}></span><span class="nm">${esc(r.title || baseName(r.dir) || r.id)}</span>` +
        (r.done ? `<span class="done" title="Marked done">${I('check')}</span>` : "") +
        (nPerm ? `<span class="npm" title="${nPerm} permission${nPerm > 1 ? "s" : ""} pending">${I('warn')}${nPerm > 1 ? nPerm : ""}</span>` : "") +
        (pane?.unread ? `<span class="un" title="Unread activity"></span>` : "") +
        (kids ? `<span class="kids" title="${kids} child session${kids > 1 ? "s" : ""}">${kids}${I('subagent')}</span>` : "") +
        (open && paneN > 1 ? `<span class="grp" title="Docked in pane ${gi + 1} — drag to rearrange">${I('panes')}${gi + 1}</span>` : "") +
        `</div>` +
        `<div class="s">${esc(status)}</div>`;
      if (App.paneBySid[r.id]) it.classList.add("open");
      if (open && paneN > 1) it.classList.add("grouped");
      it.draggable = true;
      it.title = `${r.title || baseName(r.dir) || r.id}${r.dir ? "\n" + r.dir : ""}` +
        `\nClick to open · drag onto a pane to add it to the group`;
      it.addEventListener("dragstart", e => {
        App._d0 = { x: e.clientX, y: e.clientY };
        e.dataTransfer.setData("application/x-ds-session",
          JSON.stringify({ id: r.id, dir: r.dir, title: r.title }));
        e.dataTransfer.effectAllowed = "copy";
        document.body.classList.add("ds-drag");
      });
      it.addEventListener("dragend", () => document.body.classList.remove("ds-drag"));
      // drop on a row = reorder within this group (persisted as App.order)
      it.addEventListener("dragover", e => {
        if (!e.dataTransfer.types.includes("application/x-ds-session")) return;
        e.preventDefault();
        const top = e.offsetY < it.offsetHeight / 2;
        it.classList.toggle("dropt", top); it.classList.toggle("dropb", !top);
      });
      it.addEventListener("dragleave", () => it.classList.remove("dropt", "dropb"));
      it.addEventListener("drop", e => {
        e.preventDefault(); it.classList.remove("dropt", "dropb");
        let d; try { d = JSON.parse(e.dataTransfer.getData("application/x-ds-session")); } catch { return; }
        if (!d.id || d.id === r.id) return;
        // this row's rendered group = contiguous .sb-item siblings
        let hdr = it;
        while (hdr.previousElementSibling && !hdr.previousElementSibling.classList.contains("sb-group"))
          hdr = hdr.previousElementSibling;
        const sids = [];
        for (let cur = hdr.classList.contains("sb-group") ? hdr.nextElementSibling : hdr;
             cur && !cur.classList.contains("sb-group"); cur = cur.nextElementSibling)
          if (cur.classList.contains("sb-item") && !cur.classList.contains("ghost")) sids.push(cur.dataset.sid);
        const idx = sids.indexOf(d.id); if (idx >= 0) sids.splice(idx, 1);
        const at = sids.indexOf(r.id) + (e.offsetY >= it.offsetHeight / 2 ? 1 : 0);
        sids.splice(Math.max(0, at), 0, d.id);
        (App.order ||= {});
        sids.forEach((s, i) => App.order[s] = i * 10);
        App.saveSoon(); Sidebar.refreshSoon();
      });
      it.onclick = () => App.openSession(r);
      it.ondblclick = e => {
        e.preventDefault();
        App.renameSession(r, it);
      };
      it.addEventListener("auxclick", e => {
        if (e.button !== 1) return;                 // middle-click = close its pane
        const pid = App.paneBySid[r.id];
        if (pid) { e.preventDefault(); App.closePane(pid); }
      });
      it.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); App.openSession(r); }
        else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); this.ctx(e, r); }
      };
      it.oncontextmenu = e => { e.preventDefault(); this.ctx(e, r); };
      // ⋯ overflow — same menu as right-click, for users who never
      // discover context menus
      const xb = el("button", "sb-x"); xb.innerHTML = I("dotsH");
      xb.title = "Session options";
      xb.tabIndex = -1;
      xb.onclick = e => {
        e.stopPropagation();
        this.ctx({ clientX: e.clientX, clientY: e.clientY, preventDefault() { } }, r);
      };
      it.querySelector(".t").appendChild(xb);
      r._node = it;
      return it;
    };

    const mkGroup = (name, items, startClosed, folder) => {
      if (!items.length && !folder) return;
      const closed0 = folder ? !!(App.folders?.[folder]?.collapsed)
                             : (App.sbGroups?.[name] ?? startClosed);
      const g = el("div", "sb-group" + (folder ? " sb-folder" : "") + (closed0 ? " closed" : ""));
      g.innerHTML = `<span class="cg">${I('chevD')}</span>` +
        (folder ? `<span class="fi">${I('folder')}</span>` : "") +
        `<span>${esc(name)}</span>`;
      if (items.length) g.appendChild(el("span", "n", String(items.length)));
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
      // manual order (drag-to-reorder): rows with a key keep their arrangement;
      // rows without one land on top by recency
      const o = App.order || {};
      const sorted = items.some(r => r.id in o)
        ? [...items].sort((a, b) => (o[a.id] ?? -1) - (o[b.id] ?? -1))
        : items;
      for (const r of nest(sorted)) list.appendChild(mkItem(r));
    };

    // remote group chrome: click toggles collapse; + spawns a session on the
    // host; right-click gets probe/new/manage actions.
    const wireRemoteGroup = (g, h, items) => {
      g.onclick = e => {
        if (e.target.closest(".rm-plus")) return;
        g.classList.toggle("closed");
        (App.sbGroups ||= {})["r:" + h.id] = g.classList.contains("closed");
        App.saveSoon();
        for (const r of items) r._node?.classList.toggle("hidden", g.classList.contains("closed"));
      };
      const plus = el("button", "rm-plus", "+");
      plus.title = `New session on ${h.label}`;
      plus.onclick = e => { e.stopPropagation(); Remote.newSession(h, plus); };
      g.appendChild(plus);
      g.oncontextmenu = e => {
        e.preventDefault();
        CtxMenu.show(e.clientX, e.clientY, [
          { label: `New session on ${h.label}…`, onClick: () => Remote.newSession(h, CtxMenu.at()) },
          { label: "Refresh session list", onClick: () => Remote.refreshSessions(h) },
          { label: "Probe host", onClick: () => Remote.probe(h) },
          { sep: true },
          { label: "Remote hosts…", onClick: () => Remote.manager() },
        ]);
      };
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

    // remote hosts — a group per saved host, session list from `devin list`
    // over ssh (Remote.sessions); header gets + (new remote session) and a
    // context menu (refresh/manage). Server icon marks the group.
    // Rendered ABOVE Archived — live servers aren't dead storage.
    for (const h of (App.remoteHosts || [])) {
      const items = (Remote.sessions[h.id] || []).filter(match);
      const st = Remote.status[h.id];
      if (!items.length && !st?.up) {
        // unprobed/down host still shows a stub group so it's discoverable
        const g = el("div", "sb-group sb-remote" + ((App.sbGroups?.["r:" + h.id]) ? " closed" : ""));
        g.innerHTML = `<span class="cg">${I('chevD')}</span><span class="fi">${I('server')}</span><span>${esc(h.label)}</span>`;
        const dot = el("span", "rm-dot-wrap");
        dot.dataset.rdot = h.id;
        dot.innerHTML = Remote.dot(h);
        g.appendChild(dot);
        wireRemoteGroup(g, h, []);
        list.appendChild(g);
        continue;
      }
      const g = el("div", "sb-group sb-remote" + ((App.sbGroups?.["r:" + h.id]) ? " closed" : ""));
      g.innerHTML = `<span class="cg">${I('chevD')}</span><span class="fi">${I('server')}</span><span>${esc(h.label)}</span>`;
      const dot = el("span", "rm-dot-wrap");
      dot.dataset.rdot = h.id;
      dot.innerHTML = Remote.dot(h);
      g.appendChild(dot);
      if (items.length) g.appendChild(el("span", "n", String(items.length)));
      wireRemoteGroup(g, h, items);
      list.appendChild(g);
      for (const r of nest(items)) list.appendChild(mkItem(r));
    }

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

  prompt(anchor, title, cb, value = "") {
    this._open(anchor, [{ input: true, placeholder: title, value, onEnter: v => cb(v) }]);
  },

  // Styled yes/no — replaces native confirm() which pops a raw browser
  // dialog that clashes with the whole design language.
  confirm(anchor, { title, body, ok = "Delete" }, cb) {
    this._open(anchor, [
      { header: title },
      ...(body ? [{ text: body }] : []),
      { label: "Cancel", onClick() { } },
      { label: ok, danger: true, onClick: cb },
    ]);
  },

  // Single bound keydown handler for #popup — installed once, not per open
  // (the old per-open addEventListener leaked one handler per open). Handles
  // Tab cycling, arrow-key nav for EVERY menu (not just search), and Enter.
  _key(ev) {
    const pop = $("#popup");
    const items = () => $$(".mi", pop).filter(mi =>
      !mi.classList.contains("hidden") && !mi.classList.contains("dis"));
    if (ev.key === "Tab") {
      ev.preventDefault();
      const f = $$(".mi,.search,.pp-b", pop).filter(x =>
        !x.classList.contains("hidden") && !x.classList.contains("dis"));
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      f[(i + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      return;
    }
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const vis = items();
      if (!vis.length) return;
      let n = this._navIdx + (ev.key === "ArrowDown" ? 1 : -1);
      if (n >= vis.length) n = -1;
      if (n < -1) n = vis.length - 1;
      this._navIdx = n;
      vis.forEach((mi, i) => mi.classList.toggle("on", i === n));
      if (n >= 0) vis[n].scrollIntoView({ block: "nearest" });
      return;
    }
    if (ev.key === "Enter") {
      // a focused .mi clicks natively; search inputs pick the .on/first row;
      // popup-body focus picks .on/first too (arrow-down menus)
      if (ev.target.classList?.contains("mi")) return;
      if (ev.target.dataset?.kind === "prompt") return; // handled by its own keydown
      const vis = items();
      if (!vis.length) return;
      ev.preventDefault();
      (vis[Math.max(0, this._navIdx)] || vis[0]).click();
    }
  },

  _open(anchor, items, searchTitle) {
    const pop = $("#popup");
    if (!pop.classList.contains("hidden") && this._anchor === anchor) {
      this.hide();
      return;
    }
    pop.innerHTML = "";
    pop.setAttribute("role", "menu");
    pop.tabIndex = -1;                    // focusable so arrows/Esc reach _key
    pop.classList.toggle("srch", !!searchTitle);
    this._navIdx = -1;
    this._anchor = anchor;
    if (!this._keyBound) { pop.addEventListener("keydown", this._keyBound = this._key.bind(this)); }
    const rect = anchor.getBoundingClientRect();
    let focused = false;
    if (searchTitle) {
      const inp = el("input", "search");
      inp.placeholder = "Search " + searchTitle.toLowerCase() + "…";
      pop.appendChild(inp);
      inp.oninput = () => {
        const q = inp.value.toLowerCase();
        $$(".mi", body).forEach(mi =>
          mi.classList.toggle("hidden", q && !(mi.dataset.t || "").toLowerCase().includes(q)));
        this._navIdx = -1;
      };
      var body = el("div", "pbd");
      pop.appendChild(body);
      setTimeout(() => inp.focus(), 0);
      focused = true;
    } else {
      var body = pop;
    }
    let n = 0;
    for (const it of items) {
      if (it.sep) { body.appendChild(el("div", "sep")); continue; }
      if (it.header) {
        const ph = el("div", "ph");
        ph.innerHTML = (it.icon ? `<span class="mi-ico">${it.icon}</span> ` : "") + esc(it.header);
        body.appendChild(ph);
        continue;
      }
      if (it.text) {
        const pt = el("div", "pt");
        pt.textContent = it.text;
        body.appendChild(pt);
        continue;
      }
      if (it.input) {
        const inp = el("input", "search");
        inp.dataset.kind = "prompt";
        inp.placeholder = it.placeholder || "";
        inp.value = it.value || "";
        inp.onkeydown = ev => { if (ev.key === "Enter") { this.hide(); it.onEnter(inp.value.trim()); } };
        body.appendChild(inp);
        // OK/Cancel — Enter alone had no visible commit affordance
        const btns = el("div", "pp-btns");
        const no = el("button", "pp-b", "Cancel");
        no.onclick = () => this.hide();
        const ok = el("button", "pp-b ok", "OK");
        ok.onclick = () => { this.hide(); it.onEnter(inp.value.trim()); };
        btns.append(no, ok);
        body.appendChild(btns);
        setTimeout(() => inp.focus(), 0);
        focused = true;
        continue;
      }
      if (it.hint) {
        // pinned footer: append to pop, outside the scrollable body
        const pf = el("div", "pf");
        pf.innerHTML = it.hint;
        pop.appendChild(pf);
        continue;
      }
      const mi = el("button", "mi" + (it.dis ? " dis" : "") + (it.danger ? " dg" : ""));
      mi.setAttribute("role", "menuitem");
      mi.style.setProperty("--pd", Math.min(n++ * 0.016, 0.09) + "s");
      mi.dataset.t = it.label || "";
      const ck = typeof it.checked === "function" ? it.checked() : it.checked;
      mi.innerHTML = (it.icon ? `<span class="mi-ico"${it.ic ? ` style="color:${it.ic}"` : ""}>${it.icon}</span>` : "") +
        `<span class="ml">${esc(it.label || "")}</span>` +
        (it.desc ? `<span class="d">${esc(it.desc)}</span>` : "") +
        (ck ? `<span class="ck">${I('check')}</span>` : "");
      // it.tail = raw trusted HTML appended at row end (status dots, badges)
      if (it.tail) mi.insertAdjacentHTML("beforeend", it.tail);
      if (it.dis) {
        mi.setAttribute("aria-disabled", "true");
        if (it.why) mi.title = it.why;
        else if (it.desc) mi.title = it.desc;
      }
      if (!it.dis) mi.onclick = () => { this.hide(); it.onClick && it.onClick(); };
      body.appendChild(mi);
    }
    pop.classList.remove("hidden");
    if (!focused) setTimeout(() => pop.focus(), 0);  // arrows work in plain menus
    // Position below anchor, flip above when clipped — all math in VIEWPORT
    // px (rect/innerHeight are viewport units; offsetWidth and style.left
    // are zoom-space units at body.zoom≠1 — convert only at assignment).
    const z = App._zoom || 1;
    // cap pathological menus (the model list is ~112 rows) BEFORE measuring —
    // ph must reflect the capped height or flip math is wrong
    pop.style.maxHeight = (window.innerHeight - 16) / z + "px";
    pop.style.overflowY = "auto";
    // getBoundingClientRect is already in viewport px — fractional-zoom safe,
    // unlike offsetWidth*z which compounds rounding error
    const pb = pop.getBoundingClientRect();
    const pw = pb.width, ph = pb.height;
    let x = rect.left, y = rect.bottom + 4;
    if (x + pw > window.innerWidth - 8) x = window.innerWidth - pw - 8;
    // flip above the anchor when the popup would hug the bottom edge —
    // 64px clearance keeps it out of the footer zone (a prompt pinned
    // against the New-session pill reads as broken even when onscreen)
    if (y + ph > window.innerHeight - 64) y = rect.top - ph - 4;
    // hard clamp BOTH edges — a stale/detached anchor rect (sidebar refresh
    // races) or one off the viewport must never strand the popup offscreen
    x = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - pw - 8));
    y = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - ph - 8));
    pop.style.left = x / z + "px";
    pop.style.top = y / z + "px";
    this._esc = ev => {
      if (ev.type === "keydown" && ev.key !== "Escape") return;
      const onAnchor = this._anchor && this._anchor.contains(ev.target);
      if (ev.type === "keydown" || (!pop.contains(ev.target) && !onAnchor)) this.hide();
    };
    // Both listeners removed in hide() — a `{once:true}` keydown died on the
    // first non-Escape key, leaving later Esc presses dead in prompts.
    setTimeout(() => {
      document.addEventListener("mousedown", this._esc);
      document.addEventListener("keydown", this._esc);
    }, 0);
  },

  hide() {
    $("#popup").classList.add("hidden");
    this._anchor = null;
    this._navIdx = -1;
    document.removeEventListener("mousedown", this._esc);
    document.removeEventListener("keydown", this._esc);
  },
};

const CtxMenu = {
  _x: 0, _y: 0,

  // Ghost anchor at the last menu position — Popup.prompt needs an element
  // to hang on, and ctx-menu actions (Rename…) fire after the menu closes.
  // Coords are clamped into the viewport: a stale _x/_y (window resized,
  // menu moved) must never seed an offscreen anchor.
  at() {
    const gx = Math.min(Math.max(0, this._x), window.innerWidth - 4);
    const gy = Math.min(Math.max(0, this._y), window.innerHeight - 4);
    const d = document.createElement("div");
    d.style.cssText = `position:fixed;left:${gx}px;top:${gy}px;width:2px;height:2px;pointer-events:none`;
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
    // flip left/up of the cursor when there's no room — same edge behavior
    // as Popup (a menu that slides over its own click point feels broken)
    let cx = x, cy = y;
    if (cx + mw > window.innerWidth - 8) cx -= mw;
    if (cy + mh > window.innerHeight - 8) cy -= mh;
    cx = Math.min(Math.max(8, cx), Math.max(8, window.innerWidth - mw - 8));
    cy = Math.min(Math.max(8, cy), Math.max(8, window.innerHeight - mh - 8));
    m.style.left = cx / z + "px";
    m.style.top = cy / z + "px";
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
        const none = el("button", "sw none"); none.innerHTML = I("x");
        none.title = "Clear color";
        none.onclick = () => { this.hide(); it.onPick && it.onPick(null); };
        row.appendChild(none);
        host.appendChild(row);
        continue;
      }
      const mi = el("button", "mi" + (it.sub ? " has-sub" : ""), it.label);
      if (it.danger) mi.style.color = "var(--red)";
      if (it.sub) {
        const ch = el("span", "chev"); ch.innerHTML = I("chevR");
        mi.appendChild(ch);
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
