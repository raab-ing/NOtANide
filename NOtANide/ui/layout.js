// layout.js — binary split-tree for panes (Devin-style drag-to-dock).
// node = {t:'leaf', pane:paneId} | {t:'split', dir:'r'|'c', kids:[...], size:[w,...]}
//   dir 'r' = flex row (side-by-side columns), 'c' = flex column (stacked rows)
//   size = flex-grow weights (proportions; need not sum to 1)
"use strict";

const Layout = {
  root: null,

  leaf(pane, el) { return { t: "leaf", pane, el }; },
  leaves(n = this.root, out = []) {
    if (!n) return out;
    if (n.t === "leaf") out.push(n.pane);
    else for (const k of n.kids) this.leaves(k, out);
    return out;
  },
  leafIndex(sid) {
    const pid = App.paneBySid[sid]
      || Object.values(App.panes).find(p => p.sessionId === sid)?.pane;
    return pid ? this.leaves().indexOf(pid) : -1;
  },

  // locate leaf's slot: {split, index} — split=null means root leaf
  locate(pane, n = this.root, parent = null) {
    if (!n) return null;
    if (n.t === "leaf") return n.pane === pane ? { split: parent, index: 0, node: n } : null;
    for (let i = 0; i < n.kids.length; i++) {
      const k = n.kids[i];
      if (k.t === "leaf" && k.pane === pane) return { split: n, index: i, node: k };
      const r = this.locate(pane, k, n);
      if (r) return r;
    }
    return null;
  },

  mount(pane, paneEl, drop) {
    const leaf = this.leaf(pane, paneEl);
    if (!this.root) { this.root = { t: "split", dir: "r", kids: [leaf], size: [1] }; this.render(); return; }
    const targetPane = drop?.target, zone = drop?.zone;
    const loc = targetPane && zone && zone !== "c" ? this.locate(targetPane) : null;
    if (!loc) { // append to root row
      if (this.root.t !== "split") this.root = { t: "split", dir: "r", kids: [this.root], size: [1] };
      this.root.kids.push(leaf); this.root.size.push(1);
      this._equal(this.root);
    } else {
      const dir = (zone === "l" || zone === "r") ? "r" : "c";
      const before = (zone === "l" || zone === "t");
      const { split, index } = loc;
      if (!split) { this.root = { t: "split", dir, kids: before ? [leaf, loc.node] : [loc.node, leaf], size: [1, 1] }; }
      else if (split.dir === dir) {
        const at = index + (before ? 0 : 1);
        split.kids.splice(at, 0, leaf); split.size.splice(at, 0, 1);
        this._equal(split);
      } else {
        const kids = before ? [leaf, loc.node] : [loc.node, leaf];
        split.kids[index] = { t: "split", dir, kids, size: [1, 1] };
      }
    }
    this.render();
  },

  // detach leaf; single-kid splits collapse into their parent
  unmount(pane) {
    const loc = this.locate(pane);
    if (!loc) return;
    if (!loc.split) { this.root = null; this.render(); return; }
    loc.split.kids.splice(loc.index, 1);
    loc.split.size.splice(loc.index, 1);
    this._collapse();
    this.render();
  },

  move(pane, targetPane, zone) {
    if (!targetPane || pane === targetPane) return;
    const leaf = this.locate(pane)?.node || this.leaf(pane);
    this.unmount(pane);
    const loc = this.locate(targetPane);
    if (!loc || !zone || zone === "c") { // append to root end
      if (!this.root) this.root = { t: "split", dir: "r", kids: [leaf], size: [1] };
      else { this.root.kids.push(leaf); this.root.size.push(1); this._equal(this.root); }
    } else {
      const dir = (zone === "l" || zone === "r") ? "r" : "c";
      const before = (zone === "l" || zone === "t");
      if (!loc.split) this.root = { t: "split", dir, kids: before ? [leaf, loc.node] : [loc.node, leaf], size: [1, 1] };
      else if (loc.split.dir === dir) {
        const at = loc.index + (before ? 0 : 1);
        loc.split.kids.splice(at, 0, leaf); loc.split.size.splice(at, 0, 1);
        this._equal(loc.split);
      } else {
        loc.split.kids[loc.index] = { t: "split", dir, kids: before ? [leaf, loc.node] : [loc.node, leaf], size: [1, 1] };
      }
    }
    this.render();
  },

  _equal(split) { const w = 1; for (let i = 0; i < split.kids.length; i++) split.size[i] = w; },

  // every split node equal → the whole pane grid evens out recursively
  _equalAll(n) {
    if (!n || n.t !== "split") return;
    this._equal(n);
    for (const k of n.kids) this._equalAll(k);
  },

  _collapse() {
    const walk = n => {
      if (!n || n.t !== "split") return n;
      n.kids = n.kids.map(walk).filter(Boolean);
      if (n.kids.length === 0) return null;
      if (n.kids.length === 1) return n.kids[0];
      return n;
    };
    this.root = walk(this.root);
    if (this.root && this.root.t === "leaf") this.root = { t: "split", dir: "r", kids: [this.root], size: [1] };
  },

  // ---------- render (reparents .pane els — transcript DOM survives) ----------

  render() {
    const host = $("#lroot");
    if (!host) return;
    host.replaceChildren();
    if (this.root?.t === "split" && this.root.kids.length) host.appendChild(this._renderSplit(this.root));
    else if (this.root?.t === "leaf") this._mountNode(host, this.root);
    Sidebar.refreshSoon?.();
  },

  _renderSplit(n) {
    const d = el("div", "lsplit");
    d.style.flexDirection = n.dir === "r" ? "row" : "column";
    n.kids.forEach((k, i) => {
      if (i) {
        const s = el("div", "splitter" + (n.dir === "c" ? " v" : ""));
        this._wireSplit(s, n, i - 1);
        d.appendChild(s);
      }
      this._mountNode(d, k, n, i);
    });
    return d;
  },

  // child sizing: flex-grow weight on the rendered element
  _mountNode(parentEl, node, split, i) {
    if (node.t === "leaf") {
      const paneEl = node.el || document.getElementById(node.pane);
      if (!paneEl) return;
      if (split) paneEl.style.flex = `${split.size[i] || 1} 1 0`;
      parentEl.appendChild(paneEl);
    } else {
      const d = this._renderSplit(node);
      if (split) d.style.flex = `${split.size[i] || 1} 1 0`;
      parentEl.appendChild(d);
    }
  },

  _wireSplit(div, node, i) {
    div.addEventListener("mousedown", e => {
      e.preventDefault();
      div.classList.add("drag");
      const horiz = node.dir === "r";
      const splitEl = div.parentElement;
      const kids = [...splitEl.children].filter(c => !c.classList.contains("splitter"));
      const a = kids[i], b = kids[i + 1];
      const span = (horiz ? splitEl.getBoundingClientRect().width : splitEl.getBoundingClientRect().height) || 1;
      const p0 = horiz ? e.clientX : e.clientY;
      const s0 = node.size[i], s1 = node.size[i + 1], tot = s0 + s1;
      const move = ev => {
        const d = ((horiz ? ev.clientX : ev.clientY) - p0) / span * tot;
        node.size[i] = Math.max(0.06, Math.min(tot - 0.06, s0 + d));
        node.size[i + 1] = tot - node.size[i];
        a.style.flex = `${node.size[i]} 1 0`;
        b.style.flex = `${node.size[i + 1]} 1 0`;
      };
      const up = () => {
        div.classList.remove("drag");
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        App.saveSoon();
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });
    const center = () => {
      const t = node.size[i] + node.size[i + 1];
      node.size[i] = node.size[i + 1] = t / 2;
      this.render();
      App.saveSoon();
    };
    div.title = "Drag to resize · double-click to center · right-click for options";
    div.addEventListener("dblclick", center);
    div.addEventListener("contextmenu", e => {
      e.preventDefault();
      CtxMenu.show(e.clientX, e.clientY, [
        { label: "Center this divider", onClick: center },
        { label: node.dir === "r" ? "Even out this row" : "Even out this column",
          onClick: () => { this._equal(node); this.render(); App.saveSoon(); } },
        { sep: true },
        { label: "Even out all splits", onClick: () => {
          this._equalAll(this.root); this.render(); App.saveSoon(); } },
      ]);
    });
  },

  // ---------- drop zones ----------

  zoneOf(e, paneEl) {
    const r = paneEl.getBoundingClientRect();
    if (!r.width || !r.height) return "c";
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const E = 0.22, cands = [];
    if (x < E) cands.push(["l", x]); if (x > 1 - E) cands.push(["r", 1 - x]);
    if (y < E) cands.push(["t", y]); if (y > 1 - E) cands.push(["b", 1 - y]);
    if (!cands.length) return "c";
    cands.sort((a, b) => a[1] - b[1]);
    return cands[0][0];
  },

  showDz(paneEl, zone, moving) {
    let dz = paneEl._dz;
    if (!dz) { dz = el("div", "dz"); paneEl.appendChild(dz); paneEl._dz = dz; }
    // one overlay at a time — hovering pane B must clear pane A's zone
    $$(".dz.on").forEach(d => { if (d !== dz) d.classList.remove("on"); });
    // dwell timer for the drop guard — reset only when the zone changes
    if (paneEl._dzZone !== zone) { paneEl._dzZone = zone; paneEl._dzT = Date.now(); }
    const labels = moving
      ? { l: `${I('arrowL')} Move left`, r: `Move right ${I('arrowR')}`, t: `${I('arrowU')} Move above`, b: `Move below ${I('arrowD')}`, c: `${I('plus')} Move to end` }
      : { l: `${I('pane')} Split left`, r: `Split right ${I('pane')}`, t: `${I('rows')} Split above`, b: `Split below ${I('rows')}`, c: `${I('plus')} Add as column` };
    dz.className = `dz on z-${zone}`;
    dz.innerHTML = labels[zone] || "";
  },
  hideDz() { $$(".dz.on").forEach(d => d.classList.remove("on")); },

  // ---------- persistence ----------

  serialize(n = this.root) {
    if (!n) return null;
    if (n.t === "leaf") {
      const s = App.panes[n.pane];
      if (!s) return null;
      return s.sessionId ? { s: s.sessionId } : s.cwd ? { c: s.cwd } : null;
    }
    const kids = n.kids.map(k => this.serialize(k)).filter(Boolean);
    if (!kids.length) return null;
    return { d: n.dir, k: kids, z: n.size.map(x => +x.toFixed(4)) };
  },

  restoreTree(t, keyMap) {
    const seen = new Set();
    const deser = n => {
      if (!n) return null;
      if (n.s || n.c) {
        const p = keyMap[n.s] ?? keyMap["cwd:" + n.c];
        if (!p || seen.has(p)) return null;
        seen.add(p);
        return this.leaf(p, document.getElementById(p));
      }
      if (!Array.isArray(n.k)) return null;
      const kids = n.k.map(deser).filter(Boolean);
      if (!kids.length) return null;
      return { t: "split", dir: n.d === "c" ? "c" : "r", kids,
               size: Array.isArray(n.z) && n.z.length === kids.length ? n.z : kids.map(() => 1) };
    };
    const restored = deser(t);
    if (restored) {
      this.root = restored.t === "split" ? restored : { t: "split", dir: "r", kids: [restored], size: [1] };
      this._collapse();
      // panes missing from the saved tree (edge cases) keep their slots at the end
      for (const p of this.leaves()) seen.add(p);
      for (const pid of Object.keys(App.panes))
        if (!seen.has(pid)) { this.root.kids.push(this.leaf(pid, document.getElementById(pid))); this.root.size.push(1); }
      this.render();
    }
  },
};
