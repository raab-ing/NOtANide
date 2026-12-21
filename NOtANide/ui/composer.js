// composer.js — the input row per pane: textarea, attach, mode/model chips,
// send/stop, and the run-time queue (Enter = steer, Ctrl+Enter = queue).
"use strict";

class Composer {
  constructor(sess, rootEl) {
    this.sess = sess;
    this.root = $(".composer", rootEl);
    this.input = $(".c-input", this.root);
    this.sendBtn = $(".c-send", this.root);
    this.attachs = $(".c-attachs", this.root);
    this.modeChip = $(".chip.mode", this.root);
    this.modelChip = $(".chip.model", this.root);
    this.thinkChip = $(".chip.think", this.root);
    this.dirChip = $(".chip.dir", this.root);
    this.images = [];
    this.files = [];

    // send/stop glyph morph — both spans live once; refresh() only flips .stop
    this.sendBtn.innerHTML = `<span class="g-up">⬆</span><span class="g-stop">■</span>`;

    // drag-drop anywhere on the pane: images go through the image pipeline;
    // other files embed as text resources (WebView2 File objects carry no
    // disk path — .path is Electron-only)
    const wr = this.root.closest(".pane") || this.root;
    wr.addEventListener("dragover", e => {
      const dt = e.dataTransfer;
      if (!dt || ![...dt.types].includes("Files")) return;
      e.preventDefault(); dt.dropEffect = "copy";
      this.root.classList.add("drop");
    });
    wr.addEventListener("dragleave", e => {
      if (!wr.contains(e.relatedTarget)) this.root.classList.remove("drop");
    });
    wr.addEventListener("drop", e => {
      e.preventDefault(); this.root.classList.remove("drop");
      this.onDrop(e.dataTransfer.files);
    });

    // rotating placeholder leads — cycles while idle and empty
    this._leadN = 0;
    setInterval(() => {
      if (this.sess.running || this.input.value || this.input.disabled) return;
      this._leadN++;
      this.refresh();
    }, 9000);

    this.input.addEventListener("keydown", e => this.onKey(e));
    this.input.addEventListener("input", () => { this.autosize(); this.maybeAt(); this.maybeSlash(); });
    this.input.addEventListener("paste", e => this.onPaste(e));
    // ■ while running = stop; ⬆ while idle = send. Enter always steers/sends.
    this.sendBtn.onclick = () => { if (this.sess.running) this.sess.cancel(); else this.primary(); };
    $(".cb.attach", this.root).onclick = e => this.attachMenu(e.currentTarget);
    $(".cb.slash", this.root).onclick = () => this.slashMenu("");
    this.modeChip.onclick = e => this.modeMenu(e);
    this.modelChip.onclick = e => this.modelMenu(e);
    this.thinkChip.onclick = e => this.thinkMenu(e);
    this.dirChip.style.cursor = "pointer";
    this.dirChip.onclick = () => { if (this.sess.cwd) Bridge.send({ kind: "openPath", path: this.sess.cwd }); };
    this.refresh();
  }

  onKey(e) {
    const k = e.key, lc = k.length === 1 ? k.toLowerCase() : k;
    // slash menu open → Enter/Tab picks first match, Esc just closes the menu
    if (this._slash) {
      if (k === "Enter" || k === "Tab") {
        e.preventDefault(); Popup.hide();
        this._slash[0]?.onClick();
        return;
      }
      if (k === "Escape") { e.preventDefault(); this._slash = null; Popup.hide(); return; }
    }
    // Escape: exit bash mode first, then cancel a running turn (Devin parity)
    if (k === "Escape") {
      if (this.bash) { e.preventDefault(); this.bashMode(false); return; }
      if (this.sess.running) { e.preventDefault(); this.sess.cancel(); }
      return;
    }
    if (this.bash) {
      if (k === "Enter") { e.preventDefault(); this.runBash(); }
      else if (k === "Backspace" && !this.input.value) { e.preventDefault(); this.bashMode(false); }
      return;
    }
    // Ctrl+C: clear a non-empty draft (text+attachments); empty → cancel agent.
    // A real text selection keeps the native copy behavior.
    if (e.ctrlKey && lc === "c" && !e.shiftKey && !e.altKey) {
      if (window.getSelection()?.toString()) return;
      if (this.input.value || this.images.length || this.files.length) {
        e.preventDefault();
        this.input.value = ""; this.images = []; this.files = [];
        this.paintAttachs(); this.autosize();
      } else if (this.sess.running) { e.preventDefault(); this.sess.cancel(); }
      return;
    }
    // Ctrl+D: exit at empty input → close this pane
    if (e.ctrlKey && lc === "d" && !this.input.value) {
      e.preventDefault(); App.closePane(this.sess.pane); return;
    }
    // Shift+Tab: cycle permission modes · Alt+T: cycle thinking level
    if (e.shiftKey && k === "Tab") { e.preventDefault(); this.sess.cycleMode(); return; }
    if (e.altKey && lc === "t") { e.preventDefault(); this.sess.cycleThink(); return; }
    // Ctrl+R: fuzzy prompt history picker · Ctrl+G: expanded editor
    if (e.ctrlKey && lc === "r") { e.preventDefault(); this.historyPicker(); return; }
    if (e.ctrlKey && lc === "g") { e.preventDefault(); this.bigEditor(); return; }
    // `!` on empty input enters bash mode (run a shell command directly)
    if (k === "!" && !this.input.value) { e.preventDefault(); this.bashMode(true); return; }
    if (e.ctrlKey && lc === "j") {   // Ctrl+J = newline
      e.preventDefault(); this.input.value += "\n"; this.autosize(); return;
    }
    if (k === "ArrowUp" || k === "ArrowDown") {
      if (this.recall(k === "ArrowUp" ? 1 : -1)) e.preventDefault();
      return;
    }
    if (k !== "Enter") return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) return this.enqueue();   // Ctrl+Enter = queue
    // Shift+Enter, Alt+Enter = newline (Devin parity)
    if (e.shiftKey || e.altKey) {
      this.input.value += "\n"; this.autosize(); return;
    }
    this.primary();
  }

  bashMode(on) {
    this.bash = on;
    this.input.classList.toggle("bash", on);
    this.input.placeholder = on ? "$ type a shell command — Enter runs, Esc exits" :
      (this.sess.lockedElsewhere ? "Read-only — this session is open in the Devin IDE"
        : this.sess.running ? "Guide Devin while it works · Ctrl ↵ queues · Esc stops"
          : "Ask Devin…  (Enter sends · Shift+Enter newline · Ctrl+Enter queues · ↑ history)");
    if (on) this.input.focus();
  }

  async runBash() {
    const cmd = this.input.value.trim();
    if (!cmd) return this.bashMode(false);
    this.input.value = ""; this.autosize();
    this.sess.sysLine("$ " + cmd);
    try {
      const r = await Bridge.request("shell.exec", { cmd, cwd: this.sess.cwd || "", timeoutMs: 60000 }, 90000);
      const res = r.result || {};
      const out = ((res.stdout || "") + (res.stderr ? "\n" + res.stderr : "")).trim()
        || (res.timedOut ? "(timed out)" : `(exit ${res.code})`);
      this.sess.sysLine(out + (res.timedOut ? "\n(timed out)" : ""));
    } catch (e) { this.sess.sysLine("exec failed: " + e.message); }
  }

  historyPicker() {
    const h = (this.sess.history || []).filter(Boolean);
    if (!h.length) { toast("No prompt history for this session"); return; }
    Popup.showSearch(this.input, "Prompts", h.map(t => ({
      label: t.replace(/\s+/g, " ").slice(0, 90),
      onClick: () => { this.input.value = t; this.autosize(); this.input.focus(); },
    })));
  }

  bigEditor() {
    let be = $("#bigedit");
    if (!be) {
      be = el("div"); be.id = "bigedit"; be.className = "hidden";
      be.innerHTML = `<div class="be-back"></div>
        <div class="be-panel">
          <div class="be-head"><b>Compose</b><span class="dim">Enter inserts a newline here — Insert drops it into the composer</span>
          <button class="dbt-x" id="beX">×</button></div>
          <textarea id="beTa" spellcheck="true"></textarea>
          <div class="be-foot"><button class="dbt-prune be-ins" id="beIns" style="background:var(--accent);border-color:var(--accent);color:#fff">Insert into composer</button></div>
        </div>`;
      document.body.appendChild(be);
      $(".be-back", be).onclick = () => be.classList.add("hidden");
      $("#beX", be).onclick = () => be.classList.add("hidden");
      $("#beIns", be).onclick = () => {
        this.input.value = $("#beTa", be).value;
        this.autosize(); this.input.focus();
        be.classList.add("hidden");
      };
      be.addEventListener("keydown", ev => { if (ev.key === "Escape") be.classList.add("hidden"); });
    }
    $("#beTa", be).value = this.input.value;
    be.classList.remove("hidden");
    setTimeout(() => $("#beTa", be).focus(), 0);
  }

  // `@` file autocomplete: token at caret triggers a popup listing cwd
  // entries (dirs navigable by typing `dir/`); pick inserts `@path `.
  async maybeAt() {
    if (this.bash || this.input.disabled) return;
    const pos = this.input.selectionStart;
    const before = this.input.value.slice(0, pos);
    const m = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) { Popup.hide(); return; }
    const q = m[1];
    const dirPart = q.includes("/") ? q.slice(0, q.lastIndexOf("/")) : "";
    const base = (this.sess.cwd || "") + (dirPart ? "/" + dirPart : "");
    let entries = [];
    try { entries = (await Bridge.request("fs.list", { dir: base }, 8000)).entries || []; }
    catch { return; }
    const prefix = q.slice(dirPart ? dirPart.length + 1 : 0).toLowerCase();
    const items = entries
      .filter(en => !prefix || en.name.toLowerCase().startsWith(prefix))
      .slice(0, 60)
      .map(en => ({
        label: (en.dir ? "📁 " : "📄 ") + en.name + (en.dir ? "/" : ""),
        desc: en.dir ? "" : (en.size > 1048576 ? (en.size / 1048576).toFixed(1) + " MB" : (en.size / 1024).toFixed(0) + " KB"),
        onClick: () => {
          const ins = "@" + (dirPart ? dirPart + "/" : "") + en.name + (en.dir ? "/" : " ");
          this.input.value = this.input.value.slice(0, pos - m[1].length - 1) + ins + this.input.value.slice(pos);
          this.autosize(); this.input.focus();
          if (en.dir) this.maybeAt();
        },
      }));
    if (!items.length) { Popup.hide(); return; }
    Popup.show(this.input, items);
  }

  // Shell-style prompt recall: ↑ in an empty input (or caret at position 0)
  // walks sess.history newest-first; ↓ walks back; ↓ past the end restores
  // the in-progress draft.
  recall(dir) {
    const h = this.sess.history || [];
    if (!h.length) return false;
    this.hIdx = this.hIdx ?? -1;
    if (this.hIdx === -1) {
      if (dir < 0) return false;
      if (this.input.value !== "" && this.input.selectionStart !== 0) return false;
      this.draft = this.input.value;
      this.hIdx = 0;
    } else {
      this.hIdx += dir;
      if (this.hIdx < 0) {
        this.hIdx = -1;
        this.input.value = this.draft || "";
        this.draft = "";
        this.autosize();
        return true;
      }
      if (this.hIdx >= h.length) { this.hIdx = h.length - 1; return true; }
    }
    this.input.value = h[this.hIdx];
    this.input.selectionStart = this.input.selectionEnd = 0;
    this.autosize();
    return true;
  }

  primary() {
    const text = this.input.value.trim();
    const imgs = this.images, files = this.files;
    if (!text && !imgs.length && !files.length) return;
    this.input.value = "";
    this.hIdx = -1; this.draft = "";
    this.images = []; this.files = [];
    this.paintAttachs();
    this.autosize();
    // Enter while running = mid-turn steer (midTurnPrompts), not cancel —
    // cancel lives on the ■ stop button and the Esc key.
    this.sess.send(text, imgs, files);
  }

  enqueue() {
    const text = this.input.value.trim();
    if (!text && !this.images.length && !this.files.length) return;
    this.sess.queueMessage(text, this.images, this.files);
    this.input.value = "";
    this.hIdx = -1; this.draft = "";
    this.images = []; this.files = [];
    this.paintAttachs();
    this.autosize();
  }

  autosize() {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(180, this.input.scrollHeight) + "px";
  }

  // `+` — Devin parity: attach image, attach any file, or @-mention.
  attachMenu(anchor) {
    Popup.show(anchor, [
      { label: "Attach image…", desc: "sent inline as an image", onClick: () => this.attach() },
      { label: "Attach file…", desc: "any file — sent as a file reference", onClick: () => this.attachFile() },
      { label: "Mention file…", desc: "@ path autocomplete into the prompt", onClick: () => {
        this.input.value += "@"; this.input.focus(); this.maybeAt();
      } },
    ]);
  }

  async attach() {
    try {
      const handles = await window.showOpenFilePicker({
        multiple: true,
        types: [{ description: "Images", accept: { "image/*": [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"] } }],
      });
      for (const h of handles) {
        const f = await h.getFile();
        const data = await fileToB64(f);
        this.images.push({ data, mime: f.type || "image/png", url: `data:${f.type};base64,${data}`, name: f.name });
      }
      this.paintAttachs();
    } catch { /* cancelled */ }
  }

  // Any file via the native picker — sent as an ACP resource_link so the
  // agent resolves it with its own fs tools (same as @-mention context).
  async attachFile() {
    const r = await Bridge.request("fs.pick", {}, 30000).catch(() => null);
    for (const p of r?.paths || []) {
      const name = baseName(p);
      if (!this.files.some(f => f.path === p))
        this.files.push({ path: p, name });
    }
    this.paintAttachs();
  }

  onPaste(e) {
    const items = e.clipboardData?.items || [];
    let n = 0;
    for (const it of items) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        const f = it.getAsFile();
        fileToB64(f).then(data => {
          this.images.push({ data, mime: f.type, url: `data:${f.type};base64,${data}`, name: f.name || "paste.png" });
          this.paintAttachs();
        });
        n++;
      }
    }
    if (n) e.preventDefault();
  }

  // `/` at the start of the input — built-in slash commands + skills.
  // Items insert the command text so args can follow; Enter picks the
  // first match while the popup is open.
  static CMDS = [
    ["ask", "answer a question without making changes (Plan-ish Q&A)"],
    ["plan", "switch to Plan mode for this turn"],
    ["compact", "compact the conversation to free context"],
    ["context", "show context-window usage"],
    ["fast", "toggle fast mode"],
    ["btw", "ask a side question while it works"],
    ["session-stats", "token / session usage stats"],
    ["workspace", "show workspace info"],
    ["add-dir", "add a directory to the session  <path>"],
    ["remove-dir", "remove a directory  <path>"],
    ["mcp", "MCP server status"],
    ["bug", "report a bug  <description>"],
    ["model", "pick a model  <name>"],
    ["mode", "permission mode  <name>"],
    ["status", "account / login status"],
    ["help", "command help"],
  ];

  async skillItems() {
    const cwd = this.sess.cwd || "";
    const c = this._skillCache;
    if (c && c.cwd === cwd && Date.now() - c.at < 30000) return c.items;
    if (!this._devinData) {
      const p = (await Bridge.request("paths", {}, 8000).catch(() => null)) || {};
      this._devinData = p.devinData || "";
      this._home = p.home || "";
    }
    const dirs = [
      ...(this._devinData ? [this._devinData + "\\skills"] : []),
      ...(this._home ? [this._home + "\\.agents\\skills", this._home + "\\.config\\devin\\skills"] : []),
      ...(cwd ? [cwd + "\\.devin\\skills", cwd + "\\.agents\\skills", cwd + "\\.claude\\skills"] : []),
    ];
    const items = [];
    for (const d of dirs) {
      const r = await Bridge.request("fs.list", { dir: d }, 8000).catch(() => null);
      for (const en of (r?.entries || [])) {
        if (!en.dir) continue;
        const rr = await Bridge.request("fs.read", { path: d + "\\" + en.name + "\\SKILL.md" }, 8000).catch(() => null);
        if (rr?.text == null) continue;
        const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rr.text)?.[1] || "";
        const name = (fm.match(/^name:\s*(.+)$/m)?.[1] || en.name).trim();
        const desc = (fm.match(/^description:\s*(.+)$/m)?.[1] || "").trim();
        items.push({ name, desc: desc.slice(0, 80), skill: true });
      }
    }
    this._skillCache = { cwd, at: Date.now(), items };
    return items;
  }

  slashMenu(q) {
    const ql = q.toLowerCase();
    const pick = t => {
      this.input.value = "/" + t + " ";
      this._slash = null;
      this.autosize(); this.input.focus();
    };
    const items = [];
    const cmds = Composer.CMDS.filter(([n]) => !ql || n.startsWith(ql));
    if (cmds.length) {
      items.push({ header: "commands" });
      for (const [n, d] of cmds) items.push({ label: "/" + n, desc: d, onClick: () => pick(n) });
    }
    this.skillItems().then(sk => {
      if (!this._slash) return;   // menu already closed
      const hits = sk.filter(s => !ql || s.name.startsWith(ql));
      if (!hits.length) return;
      const pop = $("#popup");
      if (!pop || pop.classList.contains("hidden")) return;
      if (items.every(i => !i.skill)) {
        pop.appendChild(el("div", "ph", "skills"));
        for (const s of hits) {
          const b = el("button", "mi");
          b.innerHTML = `<span>/${s.name}</span><span class="d">${esc(s.desc)}</span>`;
          b.onclick = () => { Popup.hide(); pick(s.name); };
          pop.appendChild(b);
          items.push({ skill: true, onClick: () => pick(s.name) });
        }
        this._slash = items.filter(i => i.onClick);
      }
    });
    if (!items.length) { this._slash = null; Popup.hide(); return; }
    this._slash = items.filter(i => i.onClick);
    Popup.show(this.input, items);
  }

  maybeSlash() {
    if (this.bash || this.input.disabled) return;
    const m = this.input.value.match(/^\/(\w*)$/);
    if (!m) { if (this._slash) { this._slash = null; Popup.hide(); } return; }
    this.slashMenu(m[1]);
  }

  paintAttachs() {
    this.attachs.innerHTML = "";
    for (const im of this.images) {
      const w = el("div", "ra");
      const img = el("img"); img.src = im.url; img.title = im.name;
      const x = el("button", "", "×");
      x.onclick = () => { this.images = this.images.filter(i => i !== im); this.paintAttachs(); };
      w.appendChild(img); w.appendChild(x);
      this.attachs.appendChild(w);
    }
    for (const f of this.files) {
      const w = el("div", "ra file");
      const nm = el("span", "rf-name", "📄 " + f.name);
      nm.title = f.path;
      const x = el("button", "", "×");
      x.onclick = () => { this.files = this.files.filter(i => i !== f); this.paintAttachs(); };
      w.appendChild(nm); w.appendChild(x);
      this.attachs.appendChild(w);
    }
  }

  static LEADS = ["Ask Devin…", "Try: fix the failing test", "Try: explain this codebase",
    "Try: refactor the hot path", "Try: write the missing docs", "Try: find why it leaks"];

  onDrop(fileList) {
    for (const f of fileList) {
      if (f.type.startsWith("image/")) {
        fileToB64(f).then(data => {
          this.images.push({ data, mime: f.type, url: `data:${f.type};base64,${data}`, name: f.name });
          this.paintAttachs();
        });
      } else if (f.size <= 512 * 1024) {
        f.text().then(txt => { this.files.push({ name: f.name, _text: txt, _mime: f.type || "text/plain" }); this.paintAttachs(); });
      } else toast(`${f.name} is too large to drop — attach it with ＋`);
    }
  }

  refresh() {
    const s = this.sess;
    const running = s.running;
    this.sendBtn.className = "c-send" + (running ? " stop" : " go");
    this.sendBtn.title = running ? "Stop (Esc)" : "Send (Enter) · queue (Ctrl+Enter)";
    this.input.disabled = !!(s.lockedElsewhere || !s.attached && s.sessionId && !s.running);
    const lead = Composer.LEADS[this._leadN % Composer.LEADS.length];
    this.input.placeholder = s.lockedElsewhere
      ? "Read-only — this session is open in the Devin IDE"
      : running
        ? "Guide Devin while it works · Ctrl ↵ queues · Esc stops"
        : `${lead}  (Enter sends · Shift+Enter newline · Ctrl+Enter queues · ↑ history)`;
    this.dirChip.textContent = baseName(s.cwd) || "—";

    // mode chip: name + style hint
    const modeNames = { "accept-edits": "Code", smart: "Smart", ask: "Ask", plan: "Plan", bypass: "Bypass Permissions" };
    const modeIcons = { "accept-edits": "⌨", smart: "✦", ask: "?", plan: "☰", bypass: "⊘" };
    const mode = s.mode || s.optionValue("mode") || "";
    this.modeChip.innerHTML = `<span>${modeIcons[mode] || "⌨"}</span><span class="lbl">${esc(modeNames[mode] || mode || "Mode")}</span>`;
    this.modeChip.classList.toggle("on", mode === "bypass" || mode === "plan");

    const modelOpt = (s.configOptions || []).find(o => o.id === "model");
    const cur = modelOpt?.options?.find(o => o.value === modelOpt.currentValue);
    this.modelChip.querySelector(".lbl").textContent = cur?.name || modelOpt?.currentValue || "Model";
    const tl = (s.configOptions || []).find(o => o.id === "thought_level");
    if (tl) this.thinkChip.querySelector(".lbl").textContent = "🧠 " + (tl.currentValue || "");
  }

  optionValue() { return ""; }

  // ---------- dropdowns ----------

  modeMenu(e) {
    const s = this.sess;
    const modes = s.modes?.length ? s.modes
      : (s.configOptions.find(o => o.id === "mode")?.options || [])
          .map(o => ({ id: o.value, name: o.name }));
    Popup.show(e.currentTarget, modes.map(m => ({
      label: m.name, desc: "", checked: m.id === s.mode || m.id === s.optionValue("mode"),
      onClick: () => s.setMode(m.id),
    })));
  }

  modelMenu(e) {
    const s = this.sess;
    const opt = (s.configOptions || []).find(o => o.id === "model");
    if (!opt) return;
    Popup.showSearch(e.currentTarget, "Model", opt.options.map(o => ({
      label: o.name || o.value, value: o.value,
      checked: o.value === opt.currentValue,
      onClick: () => s.setOption("model", o.value),
    })));
  }

  thinkMenu(e) {
    const s = this.sess;
    const items = [];
    for (const id of ["thought_level", "speed"]) {
      const opt = (s.configOptions || []).find(o => o.id === id);
      if (!opt) continue;
      items.push({ header: opt.name });
      for (const o of opt.options || [])
        items.push({
          label: `${opt.name}: ${o.name || o.value}`, checked: o.value === opt.currentValue,
          onClick: () => s.setOption(id, o.value),
        });
    }
    if (items.length) Popup.show(e.currentTarget, items);
  }
}

function fileToB64(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] || "");
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}
