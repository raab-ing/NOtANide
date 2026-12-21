// render.js — turns ACP session/update traffic into DOM blocks per pane.
// The transcript is a flat block list; the DOM only ever mounts the last
// WINDOW blocks — the single design decision that keeps us off the 4GB wall.
"use strict";

const RENDER_WINDOW = 300;

const TOOL_ICONS = {
  execute: I("terminal"), read: I("file"), edit: I("edit"), search: I("search"), think: I("brain"),
  fetch: I("download"), switch_mode: I("swap"), move: I("moveR"), delete: I("trash"), other: I("gear"),
};

class Block {
  constructor(type, data = {}) {
    this.type = type;       // user | agent | thought | tool | plan | sys | queue
    this.data = data;       // {text, toolCall, plan, ...}
    this.node = null;
    this.dirty = false;
    this.closed = false;
  }
}

class PaneView {
  constructor(rootEl) {
    this.root = rootEl;
    this.stream = $(".stream", rootEl);
    this.blocks = [];
    this.toolIdx = new Map();     // toolCallId -> Block
    this.planBlock = null;
    this.curAgent = null;         // open streaming blocks
    this.curThought = null;
    this.workGroup = null;        // open worklog details
    this.earlier = el("button", "earlier hidden");
    // routed through the session when set — it decides between expanding
    // retained blocks and re-fetching older rows from message_nodes
    this.earlier.onclick = () => (this.onEarlier ? this.onEarlier() : this.expandWindow());
    this.stream.prepend(this.earlier);
    this.extraWindow = 0;
    this.stick = true;
    this.jump = el("button", "jumpbtn hidden");
    this.jump.innerHTML = I("arrowD") + " new";
    this.jump.title = "Jump to latest";
    this.jump.onclick = () => {
      this.stick = true;
      this.stream.scrollTop = this.stream.scrollHeight;
      this.updateJump();
    };
    this.root.appendChild(this.jump);
    this.stream.addEventListener("scroll", () => {
      const s = this.stream;
      this.stick = s.scrollTop + s.clientHeight > s.scrollHeight - 60;
      if (s.scrollTop < 30 && this.hiddenCount() > 0) this.showEarlier();
      this.updateJump();
    });
    this._raf = 0;
  }

  updateJump() {
    const s = this.stream;
    const dist = s.scrollHeight - s.scrollTop - s.clientHeight;
    const comp = $(".composer", this.root);
    if (comp) this.jump.style.bottom = comp.offsetHeight + 12 + "px";
    this.jump.classList.toggle("hidden", !(dist > 240 && !this.stick));
  }

  hiddenCount() { return Math.max(0, this.blocks.length - (RENDER_WINDOW + this.extraWindow)); }

  showEarlier() {
    const n = this.hiddenCount();
    const dbMore = !!this.hasOlder?.();   // more rows exist in message_nodes
    this.earlier.classList.toggle("hidden", !(n > 0 || dbMore));
    this.earlier.innerHTML = (n > 0 ? `${I('chevU')} ${n} earlier — click to load`
                                   : `${I('chevU')} earlier history — click to load`);
  }

  expandWindow() {
    this.extraWindow += 400;
    this.rebuildAll();
    this.stream.scrollTop = 30;
  }

  // ---------- block creation ----------

  add(block) {
    this.skeleton(false);
    this.onBlock?.(block);
    block.ts ??= Date.now();
    this.blocks.push(block);
    this.closeStreamers(block.type);
    if (this.mounted(block)) {
      this.mountAtEnd(block);
      this.trimWindow();
      this.scrollStick();
    } else this.showEarlier();
    return block;
  }

  mounted(b) {
    // only the tail gets DOM
    const idx = this.blocks.indexOf(b);
    return idx >= this.hiddenCount();
  }

  mountAtEnd(b) {
    const n = this.renderBlock(b);
    b.node = n;
    if (n) { n.classList.add("ain"); this.stream.appendChild(n); }
  }

  // Skeleton placeholder while a session attaches. Removed on first real content.
  skeleton(on) {
    if (on) {
      if (this._sk) return;
      this._sk = el("div", "sk");
      this._sk.innerHTML = `<div class="sk-line w55"></div><div class="sk-line w70"></div><div class="sk-line w40"></div>`;
      this.stream.appendChild(this._sk);
    } else if (this._sk) { this._sk.remove(); this._sk = null; }
  }

  trimWindow() {
    // drop DOM nodes older than the window
    const allowed = RENDER_WINDOW + this.extraWindow;
    let mounted = 0;
    for (let i = this.blocks.length - 1; i >= 0 && mounted < allowed; i--)
      if (this.blocks[i].node) mounted++;
    for (const b of this.blocks)
      if (b.node && mounted > allowed) { b.node.remove(); b.node = null; mounted--; }
      else if (b.node) break;
  }

  rebuildAll() {
    for (const n of [...this.stream.children]) if (n !== this.earlier) n.remove();
    const start = this.hiddenCount();
    for (let i = start; i < this.blocks.length; i++) {
      const b = this.blocks[i];
      b.node = this.renderBlock(b);
      if (b.node) this.stream.appendChild(b.node);
    }
    this.showEarlier();
  }

  // Close the open streaming blocks when a different kind arrives.
  closeStreamers(newType) {
    if (newType !== "agent" && this.curAgent) {
      this.curAgent.node?.classList.remove("live");
      this.curAgent = null;
    }
    if (newType !== "thought") this.curThought = null;
    if (newType === "user" || newType === "agent") this.workGroup = null;
  }

  scrollStick() {
    if (this.statusEl && this.statusEl.parentNode === this.stream)
      this.stream.appendChild(this.statusEl);   // status line stays last
    if (this.stick) this.stream.scrollTop = this.stream.scrollHeight;
    this.updateJump();
  }

  // Schedule a cheap re-render of a streaming block's contents.
  invalidate(b) {
    if (b.dirty) return;
    b.dirty = true;
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      for (const bl of this.blocks) {
        if (!bl.dirty || !bl.node) { bl.dirty = false; continue; }
        bl.dirty = false;
        this.fillBlock(bl, bl.node);
      }
      this.scrollStick();
    });
  }

  // ---------- per-kind rendering ----------

  renderBlock(b) {
    const n = this._renderBlock(b);
    if (n && b.ts) n.title = new Date(b.ts)
      .toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return n;
  }

  _renderBlock(b) {
    switch (b.type) {
      case "user": {
        const d = el("div", "blk u-msg");
        d.innerHTML = "";
        for (const img of b.data.images || []) {
          const im = el("img", "att"); im.src = img; d.appendChild(im);
        }
        for (const f of b.data.files || []) {
          const uf = el("span", "u-file"); uf.innerHTML = I("file") + " " + esc(f);
          d.appendChild(uf);
        }
        d.appendChild(document.createTextNode(b.data.text || ""));
        return d;
      }
      case "agent": {
        const d = el("div", "blk a-msg");
        d.innerHTML = Md.render(b.data.text);
        return d;
      }
      case "thought": {
        const d = el("details", "blk tgroup");
        d.open = false;
        d.innerHTML = `<summary>Thoughts</summary><div class="tbody">${esc(b.data.text)}</div>`;
        return d;
      }
      case "tool": return this.renderTool(b);
      case "plan": return this.renderPlan(b);
      case "sys": return el("div", "blk sysline");
      case "queue": {
        const d = el("div", "blk qchip");
        d.innerHTML = `<span class="qd">queued</span><span>${esc(b.data.text)}</span>`;
        return d;
      }
    }
    return null;
  }

  fillBlock(b, node) {
    switch (b.type) {
      case "agent": node.innerHTML = Md.render(b.data.text); break;
      case "thought": {
        const t = $(".tbody", node);
        if (t) t.textContent = b.data.text;
        break;
      }
      case "tool": {
        const tc = b.data.toolCall;
        const s = $(".ts", node);
        if (s) s.textContent = toolSubtitle(tc);
        const dur = $(".dur", node);
        if (dur && b.data.elapsedMs) dur.textContent = fmtDur(b.data.elapsedMs);
        node.classList.toggle("run", tc.status === "in_progress" || tc.status === "pending");
        node.classList.toggle("fail", tc.status === "failed");
        // a finished/failed subagent keeps its stop button stale — drop it
        const sstop = node.querySelector(".t-stop");
        if (sstop && tc.status !== "in_progress" && tc.status !== "pending") sstop.remove();
        break;
      }
      case "plan": {
        const fresh = this.renderPlan(b);
        node.replaceWith(fresh); b.node = fresh;
        break;
      }
      case "sys": node.textContent = b.data.text; break;
    }
  }

  renderTool(b) {
    const tc = b.data.toolCall;
    const d = el("div", "blk tool" +
      (tc.status === "in_progress" || tc.status === "pending" ? " run" : "") +
      (tc.status === "failed" ? " fail" : ""));
    d.innerHTML =
      `<span class="ti">${TOOL_ICONS[tc.kind] || TOOL_ICONS.other}</span>` +
      `<span class="tt">${esc(tc.title || tc.kind || "tool")}</span>` +
      `<span class="ts">${esc(toolSubtitle(tc))}</span>` +
      `<span class="dur">${b.data.elapsedMs ? fmtDur(b.data.elapsedMs) : ""}</span>`;
    // running subagent → stop affordance (agentId verified against
    // subagent/cancel param shape: {sessionId, agentId})
    const sub = tc._meta?.["subagent_context"];
    const running = tc.status === "in_progress" || tc.status === "pending";
    const agentId = tc._meta?.["cognition.ai/agentId"] || sub?.runId || sub?.agentId;
    if (sub && running && agentId && this.sess?.conn) {
      const stop = el("button", "t-stop");
      stop.innerHTML = I("stop");
      stop.title = "Cancel this subagent";
      stop.onclick = ev => {
        ev.stopPropagation();
        stop.disabled = true; stop.textContent = "…";
        this.sess.conn.call("_cognition.ai/subagent/cancel",
          { sessionId: this.sess.sessionId, agentId })
          .catch(e => { stop.disabled = false; stop.innerHTML = I("stop"); toast("cancel: " + (e.message || e), true); });
      };
      d.appendChild(stop);
    }
    if (toolDetail(tc)) {
      d.style.cursor = "pointer";
      d.title = "click for output";
      d.insertAdjacentHTML("beforeend", `<span class="t-chev">${I('chevR')}</span>`);
      d.onclick = () => {
        const det = d.nextElementSibling?.classList.contains("tdetail") ? d.nextElementSibling : null;
        if (det) { det.remove(); d.classList.remove("open"); return; }
        const det2 = el("div", "tdetail");
        det2.innerHTML = toolDetailHtml(tc);
        d.after(det2);
        d.classList.add("open");
      };
    }
    return d;
  }

  renderPlan(b) {
    const d = el("div", "blk plan");
    const entries = b.data.entries || [];
    d.innerHTML = `<div class="ph">Plan</div>` + entries.map(e => {
      const st = e.status === "completed" ? `${I('boxCheck')} done`
        : e.status === "in_progress" ? `${I('clock')} doing` : I("box");
      const cls = e.status === "completed" ? "done" : e.status === "in_progress" ? "doing" : "";
      return `<div class="pi ${cls}"><span class="st">${st}</span><span>${esc(e.content || "")}</span></div>`;
    }).join("");
    return d;
  }

  statusLine() {
    return this.statusEl || (this.statusEl = el("div", "statusline"));
  }
}

function toolSubtitle(tc) {
  if (tc.rawInput) {
    const inp = tc.rawInput;
    if (typeof inp === "string") return inp.slice(0, 160);
    if (inp.command) return String(inp.command).slice(0, 160);
    if (inp.file_path) return inp.file_path;
    if (inp.path) return inp.path;
    if (inp.query) return inp.query;
    if (inp.url) return inp.url;
    if (inp.pattern) return inp.pattern;
    return "";
  }
  const locs = tc.locations || [];
  if (locs.length && locs[0].path) return locs[0].path;
  return "";
}

function toolDetail(tc) {
  return (tc.content && tc.content.length) || tc.rawOutput;
}

function toolDetailHtml(tc) {
  let html = "";
  for (const c of tc.content || []) {
    if (c.type === "content" && c.content?.type === "text") html += esc(c.content.text) + "\n";
    else if (c.type === "diff") {
      if (c.path) html += esc(c.path) + "\n";
      if (c.oldText) html += c.oldText.split("\n").map(l => `<span class="del">- ${esc(l)}</span>`).join("\n") + "\n";
      if (c.newText) html += c.newText.split("\n").map(l => `<span class="add">+ ${esc(l)}</span>`).join("\n") + "\n";
    } else if (c.type === "terminal") {
      html += `<span class="dim">[terminal ${esc(c.terminalId || "")}]</span>\n`;
    }
  }
  if (tc.rawOutput) html += esc(typeof tc.rawOutput === "string" ? tc.rawOutput : JSON.stringify(tc.rawOutput).slice(0, 4000));
  return html || '<span class="dim">(no output captured)</span>';
}

function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + "s";
  return Math.floor(s / 60) + "m " + (s % 60) + "s";
}
