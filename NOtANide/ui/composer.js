// composer.js — the input row per pane: textarea, attach, mode/model chips,
// send/stop, and the run-time queue (Enter = steer, Ctrl+Enter = queue).
"use strict";

class Composer {
  static MODE_NAMES = { "accept-edits": "Code", smart: "Smart", ask: "Ask", plan: "Plan", bypass: "Bypass" };
  static MODE_ICONS = { "accept-edits": I("keyboard"), smart: I("sparkle"), ask: I("ask"), plan: I("plan"), bypass: I("bypass") };

  constructor(sess, rootEl) {
    this.sess = sess;
    this.root = $(".composer", rootEl);
    this.input = $(".c-input", this.root);
    this.sendBtn = $(".c-send", this.root);
    this.attachs = $(".c-attachs", this.root);
    this.modeChip = $(".chip.mode", this.root);
    this.modelChip = $(".chip.model", this.root);
    this.dirChip = $(".chip.dir", this.root);
    this.images = [];
    this.files = [];

    // send/stop glyph morph — both spans live once; refresh() only flips .stop
    this.sendBtn.innerHTML = `<span class="g-up">${I('arrowU')}</span><span class="g-stop">${I('stop')}</span>`;

    // drag-drop anywhere on the pane: images go through the image pipeline;
    // other files embed as text resources (WebView2 File objects carry no
    // disk path — .path is Electron-only)
    const wr = this.root.closest(".pane") || this.root;
    wr.addEventListener("dragover", e => {
      const dt = e.dataTransfer;
      if (!dt || ![...dt.types].includes("Files")) return;
      e.preventDefault(); dt.dropEffect = "copy";
      this.root.classList.add("drop");
      wr.classList.add("drop");
    });
    wr.addEventListener("dragleave", e => {
      if (!wr.contains(e.relatedTarget)) { this.root.classList.remove("drop"); wr.classList.remove("drop"); }
    });
    wr.addEventListener("drop", e => {
      e.preventDefault(); this.root.classList.remove("drop"); wr.classList.remove("drop");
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
    this.statEl = $(".c-stat", this.root);
    this.statEl.onclick = e => this.ctxMenu(e);
    this.dirChip.style.cursor = "pointer";
    this.dirChip.onclick = () => {
      if (!this.sess.cwd) return;
      if (this.sess.host) toast(`Remote dir on ${this.sess.host.label || this.sess.host.target} — not a local path`);
      else Bridge.send({ kind: "openPath", path: this.sess.cwd });
    };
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
      // remote session → run over SSH on the host, not locally
      const host = this.sess.host;
      const r = await Bridge.request(
        host ? "remote.exec" : "shell.exec",
        host ? { target: host.target, cmd, cwd: this.sess.cwd || "", timeoutMs: 60000 }
             : { cmd, cwd: this.sess.cwd || "", timeoutMs: 60000 }, 90000);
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
          <button class="dbt-x" id="beX">${I('x')}</button></div>
          <textarea id="beTa" spellcheck="true"></textarea>
          <div class="be-foot"><button class="btn-pri be-ins" id="beIns">Insert into composer</button></div>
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
    if (this.sess.host) {
      // remote autocomplete — list the REMOTE cwd over SSH (remote.flist).
      // A remote path fed to local fs.list either fails or lies.
      const isWin = /^[A-Za-z]:[\\/]|\\\\/.test(base);
      const r = await Bridge.request("remote.flist",
        { target: this.sess.host.target, dir: base, shell: isWin ? "cmd" : "" }, 12000)
        .catch(() => null);
      if (!r || r.code !== 0) { Popup.hide(); return; }
      const lines = (r.stdout || "").split(/\r?\n/).map(s => s.trim()).filter(s => s && s !== "." && s !== "..");
      if (isWin) {
        const sep = lines.indexOf("__FILES");
        const dirs = sep < 0 ? [] : lines.slice(0, sep), files = lines.slice(sep + 1);
        entries = [...dirs.map(n => ({ name: n, dir: true, size: 0 })),
                   ...files.map(n => ({ name: n, dir: false, size: 0 }))];
      } else {
        entries = lines.map(n => ({ name: n.replace(/\/$/, ""), dir: n.endsWith("/"), size: 0 }));
      }
    } else {
      try { entries = (await Bridge.request("fs.list", { dir: base }, 8000)).entries || []; }
      catch { return; }
    }
    const prefix = q.slice(dirPart ? dirPart.length + 1 : 0).toLowerCase();
    const items = entries
      .filter(en => !prefix || en.name.toLowerCase().startsWith(prefix))
      .slice(0, 60)
      .map(en => ({
        icon: I(en.dir ? "folder" : "file"),
        label: en.name + (en.dir ? "/" : ""),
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
      { label: "Paste image from clipboard", desc: "same as Ctrl+V", onClick: () => this.pasteImage() },
      { label: "Mention file…", desc: "@ path autocomplete into the prompt", onClick: () => {
        this.input.value += "@"; this.input.focus(); this.maybeAt();
      } },
    ]);
  }

  async pasteImage() {
    try {
      const items = await navigator.clipboard.read();
      let n = 0;
      for (const it of items) {
        const t = it.types.find(t => t.startsWith("image/"));
        if (!t) continue;
        const f = await it.getType(t);
        const data = await fileToB64(f);
        this.images.push({ data, mime: t, url: `data:${t};base64,${data}`, name: "paste.png" });
        n++;
      }
      if (n) this.paintAttachs(); else toast("No image on the clipboard", true);
    } catch { toast("Clipboard read blocked — use Ctrl+V in the input", true); }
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

  // `/` at the start of the input — the menu mirrors the agent's own
  // `available_commands` advertisement (sess.commands: name, description,
  // input.hint, _meta category). CMDS is only the pre-attach fallback.
  // Items insert the command text so args can follow; Enter picks the
  // first match while the popup is open.
  static CMDS = [
    ["plan", "switch to Plan mode, or plan with a prompt  [prompt]"],
    ["ask", "switch to Ask mode (read-only)  [question]"],
    ["compact", "force conversation compaction"],
    ["context", "show context-window usage"],
    ["goal", "set a goal the agent works on until done  [<objective>]"],
    ["recap", "recap the session so far"],
    ["session-stats", "token / session usage stats"],
    ["mcp", "list configured MCP servers"],
    ["status", "check authentication status"],
    ["help", "command help"],
  ];

  async skillItems() {
    // remote sessions resolve /skills on the host's own dirs — listing our
    // local skills here would suggest commands that don't exist there
    if (this.sess.host) return [];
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
      App.lastSlash = t; App.saveSoon();
      this.autosize(); this.input.focus();
    };
    const items = [];
    const wire = this.sess.commands || [];
    // the wire's categories arrive interleaved (System appears twice) —
    // bucket by first-seen order so each header renders once. skills the
    // agent advertises are the host's own, which also fixes the old
    // remote-sessions-saw-local-skills problem skillItems() worked around.
    const src = wire.length
      ? wire.map(c => ({
          n: c.name, d: c.description || "",
          hint: c.input?.hint || "",
          cat: c._meta?.["cognition.ai/category"] || "commands",
        }))
      : Composer.CMDS.map(([n, d]) => ({ n, d, hint: "", cat: "commands" }));
    // client-side commands the agent never sees
    src.push({ n: "steps", d: "rewind or fork at an earlier step (client)", hint: "", cat: "Client" });
    const hits = src.filter(c => !ql || c.n.toLowerCase().startsWith(ql));
    // last-used command pins to the top of the unfiltered list
    if (!ql && App.lastSlash) {
      const i = hits.findIndex(c => c.n === App.lastSlash);
      if (i > 0) hits.unshift(...hits.splice(i, 1));
    }
    const byCat = new Map();
    for (const c of hits) {
      if (!byCat.has(c.cat)) byCat.set(c.cat, []);
      byCat.get(c.cat).push(c);
    }
    for (const [cat, list] of byCat) {
      items.push({ header: cat });
      for (const c of list) items.push({
        label: "/" + c.n,
        desc: (c.n === App.lastSlash ? "recent · " : "") + c.d + (c.hint ? "  " + c.hint : ""),
        onClick: () => pick(c.n),
      });
    }
    if (!wire.length) this.skillItems().then(sk => {
      if (!this._slash) return;   // menu already closed
      const hits2 = sk.filter(s => !ql || s.name.startsWith(ql));
      if (!hits2.length) return;
      const pop = $("#popup");
      if (!pop || pop.classList.contains("hidden")) return;
      if (items.every(i => !i.skill)) {
        pop.appendChild(el("div", "ph", "skills"));
        for (const s of hits2) {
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
      const x = el("button", ""); x.innerHTML = I("x");
      x.onclick = () => { this.images = this.images.filter(i => i !== im); this.paintAttachs(); };
      w.appendChild(img); w.appendChild(x);
      this.attachs.appendChild(w);
    }
    for (const f of this.files) {
      const w = el("div", "ra file");
      const nm = el("span", "rf-name");
      nm.innerHTML = I("file") + " " + esc(f.name);
      nm.title = f.path;
      const x = el("button", ""); x.innerHTML = I("x");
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
    // +N badge while messages are queued for this pane
    this.sendBtn.querySelector(".c-q")?.remove();
    const qn = s.queued?.length || 0;
    if (qn) this.sendBtn.insertAdjacentHTML("beforeend", `<span class="c-q">${qn}</span>`);
    this.input.disabled = !!(s.lockedElsewhere || !s.attached && s.sessionId && !s.running);
    const lead = Composer.LEADS[this._leadN % Composer.LEADS.length];
    this.input.placeholder = s.lockedElsewhere
      ? "Read-only — this session is open in the Devin IDE"
      : running
        ? "Guide Devin while it works · Ctrl ↵ queues · Esc stops"
        : `${lead}  (Enter sends · Shift+Enter newline · Ctrl+Enter queues · ↑ history)`;
    this.dirChip.innerHTML = (s.host ? I("server") + " " : "") + esc(baseName(s.cwd) || "—");
    this.dirChip.title = s.host
      ? `Remote dir on ${s.host.label || s.host.target} — not a local path`
      : (s.cwd || "");

    // mode chip: name + style hint
    const mode = s.mode || s.optionValue("mode") || "";
    this.modeChip.innerHTML = `<span>${Composer.MODE_ICONS[mode] || I("keyboard")}</span><span class="lbl">${esc(Composer.MODE_NAMES[mode] || mode || "Mode")}</span>`;
    this.modeChip.classList.toggle("on", mode === "bypass" || mode === "plan");

    const modelOpt = (s.configOptions || []).find(o => o.id === "model");
    const cur = modelOpt?.options?.find(o => o.value === modelOpt.currentValue);
    this.modelChip.querySelector(".lbl").textContent = cur?.name || modelOpt?.currentValue || "Model";
    const tl = (s.configOptions || []).find(o => o.id === "thought_level");
    if (tl) this.modelChip.title = `Model — ${tl.name}: ${tl.currentValue}`;
  }

  optionValue() { return ""; }

  // ---------- dropdowns ----------

  modeMenu(e) {
    const s = this.sess;
    const modes = s.modes?.length ? s.modes
      : (s.configOptions.find(o => o.id === "mode")?.options || [])
          .map(o => ({ id: o.value, name: o.name }));
    Popup.show(e.currentTarget, modes.map(m => ({
      label: m.name, icon: Composer.MODE_ICONS[m.id], desc: "",
      checked: m.id === s.mode || m.id === s.optionValue("mode"),
      onClick: () => s.setMode(m.id),
    })));
  }

  // The status widget is clickable: context usage + compact action.
  ctxMenu(e) {
    const s = this.sess;
    const items = [{ header: "Context" }];
    items.push(s.usageUsed != null && s.usageSize
      ? { label: `${fmtNum(s.usageUsed)} / ${fmtNum(s.usageSize)} tokens used`, desc: `${s.usagePct}%` }
      : { label: "usage unknown — no data yet", desc: "" });
    items.push({ sep: true },
      { label: "Compact conversation", desc: "runs /compact — frees context",
        onClick: () => s.send("/compact") },
      { label: "Show usage in transcript", desc: "/context",
        onClick: () => s.send("/context") });
    Popup.show(e.currentTarget, items);
  }

  // Model picker also owns thinking/speed — one dropdown, less chrome.
  static OPT_ICONS = { thought_level: I("brain"), speed: I("bolt") };
  static LEVEL_ICONS = v =>
    /max|ultra/i.test(v) ? I("lvl3") : /high/i.test(v) ? I("lvl2") : /med|low|min|std/i.test(v) ? I("lvl1") :
    /fast|turbo/i.test(v) ? I("bolt") : I("clock");
  static MODEL_ICONS = [
    [/claude/i, "asterisk", "#d97757"],   // Anthropic starburst
    [/gpt/i, "hex", "#74aa9c"],           // OpenAI hex
    [/gemini/i, "sparkle", "#4796e3"],    // Google sparkle
    [/kimi/i, "moon", "#7b83ff"],         // Moonshot crescent
    [/glm/i, "diamond", "#8a7cf6"],       // Zhipu diamond
    [/swe/i, "bolt", "#5b8dd9"],          // Cognition accent
    [/grok|x-?ai/i, "x", "#aaaaaa"],
    [/adaptive|auto/i, "refresh", "#9b9ba1"],
  ];
  static modelIco(name) {
    for (const [re, g, c] of Composer.MODEL_ICONS) if (re.test(name)) return [I(g), c];
    return [I("dot"), "#5e5e66"];
  }

  async modelMenu(e) {
    const anchor = e.currentTarget;   // currentTarget dies after dispatch — grab it pre-await
    const s = this.sess;
    const opt = (s.configOptions || []).find(o => o.id === "model");
    if (!opt) return;
    const items = [];
    for (const id of ["thought_level", "speed"]) {
      const o = (s.configOptions || []).find(x => x.id === id);
      if (!o) continue;
      items.push({ header: o.name, icon: Composer.OPT_ICONS[id] });
      for (const v of o.options || [])
        items.push({
          label: `${o.name}: ${v.name || v.value}`,
          icon: Composer.LEVEL_ICONS(v.name || v.value),
          checked: v.value === o.currentValue,
          onClick: () => s.setOption(id, v.value),
        });
    }
    if (items.length) items.push({ sep: true });
    const opts = [...(opt.options || [])];
    // agent's own recency order — better than our local last-pick memory
    let recents = [];
    if (s.sessionId && s.conn?.alive)
      recents = (await s.conn.call("_cognition.ai/reads/recentModelUids",
        { sessionId: s.sessionId, limit: 4 }, 8000).catch(() => null))?.uids || [];
    const seen = new Set();
    if (recents.length) {
      items.push({ header: "recent" });
      for (const uid of recents) {
        const o = opts.find(x => x.value === uid);
        if (!o || seen.has(o.value)) continue;
        seen.add(o.value);
        const [g, c] = Composer.modelIco(o.name || o.value);
        items.push({
          label: o.name || o.value, value: o.value, icon: g, ic: c,
          checked: o.value === opt.currentValue,
          onClick: () => { App.lastModel = o.value; App.saveSoon(); s.setOption("model", o.value); },
        });
      }
      if (seen.size) items.push({ sep: true });
    }
    for (const o of opts) {
      if (seen.has(o.value)) continue;
      const [g, c] = Composer.modelIco(o.name || o.value);
      items.push({
        label: o.name || o.value, value: o.value, icon: g, ic: c,
        checked: o.value === opt.currentValue,
        onClick: () => { App.lastModel = o.value; App.saveSoon(); s.setOption("model", o.value); },
      });
    }
    Popup.showSearch(anchor, "Model", items);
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
