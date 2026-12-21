// skilltools.js — Skills + Subagent providers for the Library hub.
// Skills are primarily discovered through `devin skills list --json` (it
// covers ~/.agents, ~/.claude, plugins and the Devin set — richer metadata
// than a raw file scan: provider, triggers, warnings); the fs scan still runs
// to pick up project-local and unregistered files. The "Suggest" subtab mines
// prompt_history for recurring workflows and drafts skills with an agent.
"use strict";

const LibTools = (() => {

  let paths0 = {};
  const paths = async () => {
    if (!paths0.devinData)
      paths0 = (await Bridge.request("paths", {}, 8000).catch(() => ({}))) || {};
    return paths0;
  };
  const focusedCwd = () => {
    const s = App.panes[App.focused || Object.keys(App.panes)[0]];
    return s?.cwd || "";
  };
  const baseName = p => (p || "").replace(/\\/g, "/").split("/").pop();
  const slugOf = s => (s || "").trim().toLowerCase().replace(/[^a-z0-9-_]+/g, "-").replace(/^-+|-+$/g, "");
  const normDir = d => (d || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

  function parseFm(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text || "");
    const fm = {}, body = m ? m[2] : (text || "");
    if (m) for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (kv) fm[kv[1]] = kv[2].trim();
    }
    return { fm, body };
  }
  function serFm(fm, body) {
    const lines = Object.entries(fm).filter(([, v]) => v !== "" && v != null)
      .map(([k, v]) => `${k}: ${v}`);
    return `---\n${lines.join("\n")}\n---\n\n${body || ""}`;
  }
  const relTime = t => {
    if (!t) return "";
    const d = (Date.now() - t * 1000) / 864e5;
    return d < 1 ? Math.max(1, Math.round(d * 24)) + "h ago"
      : d < 30 ? Math.round(d) + "d ago"
      : new Date(t * 1000).toLocaleDateString();
  };

  const run = async (args, timeoutMs = 30000) => {
    const exe = `"${App.devinExe || "devin"}"`;
    const r = await Bridge.request("shell.exec",
      { cmd: `${exe} ${args}`, timeoutMs }, timeoutMs + 5000).catch(() => null);
    return r?.result || { code: -1, stdout: "", stderr: "" };
  };

  // spawn a session to author a file — shared by "AI draft" and Suggest
  async function seedAuthoringSession(cwd, title, prompt) {
    App.openPane({ cwd, title, forcePane: true });
    const started = Date.now();
    const tick = setInterval(() => {
      const target = Object.values(App.panes).filter(s => s.cwd === cwd).pop();
      if (target?.sessionId || Date.now() - started > 20000) {
        clearInterval(tick);
        if (target?.sessionId) target.send(prompt);
        else toast("session did not attach — prompt not sent", true);
      }
    }, 800);
    toast(`Spawned a session in ${baseName(cwd)}`);
  }

  // ---------- shared file-item drawer (view / edit) ----------

  async function fileDrawer(it, body, foot, opts) {
    const { editable = true, extraMeta = [], warnErr = [] } = opts;
    let editing = false;

    const paint = async () => {
      body.innerHTML = ""; foot.innerHTML = "";
      // meta block
      for (const [k, v, mono] of extraMeta) body.appendChild(Library.kv(k, v, mono));
      if (it.file) {
        const fp = el("div", "mcp-kv");
        fp.appendChild(el("span", "mcp-k", "source"));
        fp.appendChild(el("span", "mcp-v mono lib-path", it.file));
        const ob = el("button", "dbt-badge mcp-open", "open");
        ob.title = "Reveal in Explorer";
        ob.onclick = () => Bridge.send({ kind: "openPath", path: it.file });
        fp.appendChild(ob);
        body.appendChild(fp);
      }
      for (const w of warnErr)
        body.appendChild(el("div", "lib-warn", w));

      if (!editing) {
        // preview
        const txt = await ensureText(it);
        const { fm, body: md } = parseFm(txt);
        if (txt == null) body.appendChild(el("div", "dim", "file not readable"));
        else {
          const pv = el("div", "lib-md");
          pv.innerHTML = Md.render(md || "(empty body)");
          body.appendChild(pv);
        }
        if (editable) {
          const eb = el("button", "lib-act"); eb.innerHTML = I("edit") + " edit";
          eb.onclick = () => { editing = true; paint(); };
          foot.appendChild(eb);
        }
        for (const a of opts.actions || []) foot.appendChild(a(it, paint));
      } else {
        // edit
        const txt = await ensureText(it);
        const { fm, body: md } = parseFm(txt || "");
        const mk = (k, input) => { const d = el("div", "mcp-kv"); d.append(el("span", "mcp-k", k), input); return d; };
        const inName = el("input", "dbt-in mcp-ef grow"); inName.value = fm.name || it.name;
        const inDesc = el("input", "dbt-in mcp-ef grow"); inDesc.value = fm.description || it.desc || "";
        inDesc.placeholder = "description";
        body.appendChild(mk("name", inName));
        body.appendChild(mk("description", inDesc));
        const ta = el("textarea", "lib-ta"); ta.spellcheck = false; ta.value = md;
        body.appendChild(ta);
        const sv = el("button", "lib-act lib-act-p", "save");
        sv.onclick = async () => {
          const nfm = { ...fm, name: inName.value.trim() || it.name, description: inDesc.value.trim() };
          const text = serFm(nfm, ta.value);
          const r = await Bridge.request("fs.write", { path: it.file, content: text }, 15000)
            .catch(e => ({ err: String(e) }));
          if (r?.err) return toast("write: " + r.err, true);
          it.text = text; it.name = nfm.name; it.desc = nfm.description;
          toast(`Saved ${it.name}`);
          editing = false; paint(); Library.redrawOpen();
        };
        const cx = el("button", "lib-act", "cancel");
        cx.onclick = () => { editing = false; paint(); };
        foot.append(sv, cx);
      }
    };
    await paint();
  }
  async function ensureText(it) {
    if (it.text != null) return it.text;
    const r = await Bridge.request("fs.read", { path: it.file }, 10000).catch(() => null);
    it.text = r?.text ?? null;
    return it.text;
  }

  // ============ SKILLS provider ============

  function skillDirs(cwd, p) {
    const out = [
      { scope: "global", path: p.devinData + "\\skills", prov: "devin" },
      { scope: "home·agents", path: p.home + "\\.agents\\skills", prov: "agents" },
      { scope: "home·claude", path: p.home + "\\.claude\\skills", prov: "claude" },
    ];
    if (cwd) out.push(
      { scope: "project", path: cwd + "\\.devin\\skills", prov: "project" },
      { scope: "project·agents", path: cwd + "\\.agents\\skills", prov: "agents" },
      { scope: "project·claude", path: cwd + "\\.claude\\skills", prov: "claude" });
    return out;
  }

  const PROV_LABEL = {
    devin: "Devin", agents: "~/.agents", claude: "~/.claude",
    project: "project", plugin: "plugin", file: "local file",
  };
  const provLabel = k => PROV_LABEL[k] || k || "unknown";
  const provKeyOf = (p, baseDir) => {
    p = (p || "").toLowerCase();
    if (/plugin/.test(baseDir || "")) return "plugin";
    if (p.includes("claude")) return "claude";
    if (p.includes("agent")) return "agents";
    if (p.includes("devin")) return "devin";
    if (p.includes("project") || p.includes("workspace")) return "project";
    return p || "file";
  };

  let skillsCache = null;
  async function scanSkills(view) {
    if (view === "suggest") return scanSuggest();
    const p = await paths();
    const items = [];
    const byDir = {};          // normDir -> item (for fs merge)

    // 1) CLI — `devin skills list --json` knows every provider + home dirs
    const res = await run("skills list --json", 20000);
    let cli = null;
    try { cli = JSON.parse(res.stdout || "null"); } catch { }
    const cliSkills = Array.isArray(cli) ? cli : (cli?.skills || []);
    for (const s of cliSkills) {
      const provKey = provKeyOf(s.provider, s.base_dir);
      const file = s.base_dir ? s.base_dir + "\\SKILL.md" : "";
      const it = {
        kind: "skill", cli: true,
        name: s.display_name || s.name || "",
        title: s.display_name || (s.name || "").replace(/^\/?[\w.-]+:/, "") || "skill",
        desc: s.description || "",
        provider: s.provider || provLabel(provKey), provKey,
        triggers: s.triggers || [],
        warnings: s.warnings || [], errors: s.errors || [],
        baseDir: s.base_dir || "", file, scope: provKey === "project" ? "project" : "global",
        mtime: 0,
        facets: { src: provKey, trig: s.triggers?.length === 1 ? s.triggers[0] : (s.triggers?.length ? "any" : "—") },
      };
      items.push(it);
      if (it.baseDir) byDir[normDir(it.baseDir)] = it;
    }

    // 2) fs scan — fills text/file for CLI rows and catches unregistered files
    for (const d of skillDirs(focusedCwd(), p)) {
      const r = await Bridge.request("fs.list", { dir: d.path }, 8000).catch(() => null);
      for (const en of (r?.entries || [])) {
        if (!en.dir) continue;
        const file = d.path + "\\" + en.name + "\\SKILL.md";
        const ex = await Bridge.request("fs.exists", { path: file }, 5000).catch(() => null);
        if (!ex?.exists) continue;
        const dirN = normDir(d.path + "\\" + en.name);
        const hit = byDir[dirN];
        if (hit) { hit.file = file; hit.mtime = en.mtime || 0; hit.scope = d.scope.startsWith("project") ? "project" : hit.scope; continue; }
        // unregistered on-disk skill
        const rr = await Bridge.request("fs.read", { path: file }, 8000).catch(() => null);
        const { fm } = parseFm(rr?.text || "");
        items.push({
          kind: "skill", name: fm.name || en.name, title: fm.name || en.name,
          desc: fm.description || "", provider: provLabel(d.prov === "project" ? "project" : d.prov),
          provKey: d.prov === "project" ? "project" : "file",
          triggers: [], warnings: [], errors: [],
          baseDir: d.path + "\\" + en.name, file,
          scope: d.scope.startsWith("project") ? "project" : "global",
          mtime: en.mtime || 0, text: rr?.text ?? null,
          facets: { src: d.scope.startsWith("project") ? "project" : "file", trig: "—" },
        });
      }
    }
    skillsCache = items;
    return items;
  }

  const skillItem = it => {
    if (it.sug) return sugItem(it);
    const chips = [{ t: it.provider, cls: "src", tip: "source provider" }];
    if (it.scope === "project") chips.push({ t: "project", cls: "scope" });
    for (const t of it.triggers || [])
      chips.push({ t: t === "user" ? "/" + t : t + " auto", cls: "trig",
        tip: t === "user" ? "invocable by name" : "model may auto-apply" });
    if (it.errors?.length) chips.push({ t: "error", cls: "err", tip: it.errors.join("\n") });
    else if (it.warnings?.length) chips.push({ t: "warn", cls: "warn", tip: it.warnings.join("\n") });
    return {
      title: it.title, desc: it.desc, chips, mtime: it.mtime,
      icon: null, group: it.provKey === "project" ? "project" : (it.provider || "other"),
      search: it.file + " " + it.baseDir + " " + it.provKey,
    };
  };

  async function skillDrawer(it, body, foot) {
    if (it.sug) return sugDrawer(it, body, foot);
    const meta = [];
    if (it.baseDir) meta.push(["base dir", it.baseDir, true]);
    meta.push(["provider", it.provider]);
    if (it.triggers?.length) meta.push(["triggers", it.triggers.join(", ")]);
    if (it.mtime) meta.push(["modified", relTime(it.mtime)]);
    const warnErr = [
      ...it.errors.map(e => "error: " + e),
      ...it.warnings.map(w => "warning: " + w)];
    const actions = [];
    // "Use in composer" for user-invocable skills
    if ((it.triggers || []).includes("user"))
      actions.push((item, repaint) => {
        const b = el("button", "lib-act"); b.innerHTML = I("send") + " use";
        b.title = "Type /" + item.name + " in the focused composer";
        b.onclick = () => {
          const sess = App.panes[App.focused || ""];
          if (!sess) return toast("No focused session", true);
          sess.composer.input.value = "/" + item.name + " ";
          sess.composer.input.focus(); sess.composer.autosize?.();
          document.querySelector(".dbtools:not(.hidden)")?.classList.add("hidden");
        };
        return b;
      });
    await fileDrawer(it, body, foot, { extraMeta: meta, warnErr, actions });
  }

  // ---------- Suggest: mine prompt_history for recurring workflows ----------

  const STOP = new Set(("the,a,and,or,to,in,of,for,on,with,is,are,was,be,an,it,its,that,this,i,we,you,my,me,please,can,could,would,should,now,then,so,not,do,does,did,from,at,by,as,into,about,there,here,what,how,when,where,which,who,will,wont,dont,cant,just,also,too,very,any,all,both,each,some,few,more,most,other,such,no,nor,only,own,same,than,then,them,they,he,she,his,her,us,out,up,down,over,under,again,once,while,before,after,between").split(","));
  const TOPICS = [
    [/ssh|sftp|scp|rsync|keeagent/i, "remote file transfer"],
    [/upload|deploy|publish|release|push to (prod|live|server)/i, "deploy / upload"],
    [/screenshot|playwright|capture|browser (test|check)/i, "browser verification"],
    [/wordpress|wp-cli|woocommerce/i, "WordPress"],
    [/commit|pull request|\bpr\b|merge|rebase/i, "git workflow"],
    [/test|spec|unit|coverage|assert/i, "testing"],
    [/mcp server|model context protocol/i, "MCP servers"],
    [/database|sqlite|sql\b|query|migration/i, "database work"],
    [/refactor|rename|extract|cleanup/i, "refactoring"],
    [/build|compile|dotnet|npm run|cargo/i, "build & compile"],
    [/log|debug|stack trace|exception|error message/i, "debugging"],
    [/review|audit|check for|look for/i, "code review"],
    [/icon|svg|css|style|theme|color|dark mode/i, "UI styling"],
    [/regex|parse|csv|json|transform|convert/i, "data transforms"],
  ];

  function normShape(s) {
    return s.toLowerCase()
      .replace(/https?:\/\/\S+/g, " <url> ")
      .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, " <q> ")
      .replace(/[a-z]:[\\/][\w.\\/ -]*|[\\/]{2}[\w.\\/ -]+/g, " <path> ")
      .replace(/\b\d{3,}\b/g, " <n> ")
      .replace(/\s+/g, " ").trim().slice(0, 140);
  }

  let sugCache = { at: 0, items: [] };
  async function scanSuggest() {
    if (Date.now() - sugCache.at < 5 * 60e3 && sugCache.items.length) return sugCache.items;
    const r = await Bridge.request("db.promptsAll", { limit: 1200 }, 90000).catch(() => null);
    const rows = r?.prompts || [];
    const dismissed = (App.lib = App.lib || {}).dismissed || {};
    const existing = new Set((skillsCache || []).map(s => slugOf(s.title || s.name)));

    // repeated normalized prompt shapes = literal recurring asks
    const shapes = {};
    // agent-generated prompts (handoffs, summaries, subagent seeds) repeat by
    // design — they'd drown out real human habits. Skip system-y text.
    const SYSISH = /^(conversation to summarize|=== message|you are (a|an|the)|summarize the conversation)|<available_skill|\bcontext:\s*user prompt\b/i;
    for (const row of rows) {
      const c = (row.content || "").trim();
      if (c.length < 12 || c.startsWith("/") || SYSISH.test(c)) continue;
      const sh = normShape(c);
      if (sh.length < 10) continue;
      (shapes[sh] = shapes[sh] || { n: 0, sids: new Set(), samples: [] });
      const g = shapes[sh];
      g.n++; g.sids.add(row.sid);
      if (g.samples.length < 3 && !g.samples.includes(c)) g.samples.push(c.slice(0, 160));
      if (row.title && !g.title) g.title = row.title;
    }
    let cands = Object.entries(shapes)
      .filter(([, g]) => g.n >= 3 && g.sids.size >= 2)
      .map(([sh, g]) => ({ sh, ...g, sids: [...g.sids] }))
      .sort((a, b) => b.n - a.n);

    // topic buckets — recurring *kinds* of work even when phrasing varies
    const buckets = {};
    for (const row of rows) {
      const c = (row.content || "").trim();
      if (c.length < 10 || SYSISH.test(c)) continue;
      for (const [re, label] of TOPICS) {
        if (!re.test(c)) continue;
        const b = (buckets[label] = buckets[label] || { n: 0, sids: new Set(), samples: [], re });
        b.n++; b.sids.add(row.sid);
        if (b.samples.length < 3 && !b.samples.includes(c)) b.samples.push(c.slice(0, 160));
      }
    }
    const topics = Object.entries(buckets)
      .filter(([, b]) => b.n >= 5 && b.sids.size >= 3)
      .map(([label, b]) => ({ label, ...b, sids: [...b.sids] }))
      .sort((a, b) => b.n - a.n);

    const sug = [];
    for (const c of cands.slice(0, 6)) {
      const slug = slugOf(c.sh.split(" ").slice(0, 5).join("-")).slice(0, 40);
      if (!slug || dismissed[slug] || existing.has(slug)) continue;
      sug.push({ sug: true, slug, title: c.title || c.samples[0].slice(0, 60),
        desc: `"${c.sh.slice(0, 90)}${c.sh.length > 90 ? "…" : ""}"`,
        n: c.n, sids: c.sids.length, samples: c.samples, why: "repeated prompt" });
    }
    for (const t of topics.slice(0, 8)) {
      const slug = slugOf(t.label).slice(0, 40);
      if (!slug || dismissed[slug] || existing.has(slug)) continue;
      if (sug.some(s => s.slug === slug)) continue;
      sug.push({ sug: true, slug, title: t.label,
        desc: `${t.n} prompts about ${t.label} across ${t.sids.length} sessions`,
        n: t.n, sids: t.sids.length, samples: t.samples, why: "recurring topic" });
    }
    const out = sug.sort((a, b) => b.n - a.n).slice(0, 10);
    sugCache = { at: Date.now(), items: out };
    return out;
  }

  const sugItem = it => ({
    title: "suggested: " + it.title,
    desc: `${it.n} prompts · ${it.sids} sessions — ${it.desc}`,
    chips: [{ t: it.why, cls: "sug" }],
    icon: null,
    search: it.slug + " " + it.samples.join(" "),
  });

  function sugDrawer(it, body, foot) {
    body.innerHTML = ""; foot.innerHTML = "";
    body.appendChild(el("div", "lib-sugwhy",
      `This pattern repeats in your prompt history — a skill would make it one command.`));
    body.appendChild(Library.kv("occurrences", `${it.n} prompts across ${it.sids} sessions`));
    const s = el("div", "lib-samples");
    s.appendChild(el("div", "mcp-k", "sample prompts"));
    for (const sm of it.samples) s.appendChild(el("div", "lib-sample", "“" + sm + "”"));
    body.appendChild(s);
    const dr = el("button", "lib-act lib-act-p"); dr.innerHTML = I("send") + " draft with AI";
    dr.onclick = () => {
      const cwd = focusedCwd();
      if (!cwd) return toast("Focus a pane with a working directory first", true);
      document.querySelector(".dbtools:not(.hidden)")?.classList.add("hidden");
      seedAuthoringSession(cwd, `skill: ${it.slug}`,
        `Create a reusable Devin skill from this recurring workflow I detected in my history.\n\n` +
        `- Pattern: ${it.title}\n- ${it.n} similar prompts across ${it.sids} sessions\n` +
        `- Examples:\n${it.samples.map(x => `  • ${x}`).join("\n")}\n\n` +
        `Write it as .devin/skills/${it.slug}/SKILL.md — YAML frontmatter ` +
        `(name: ${it.slug}, description: <one line>) then tight instructions capturing the ` +
        `workflow's steps, conventions and gotchas. Show me the file when done.`);
    };
    const ds = el("button", "lib-act", "dismiss");
    ds.onclick = () => {
      const lib = (App.lib = App.lib || {});
      (lib.dismissed = lib.dismissed || {})[it.slug] = 1;
      App.saveSoon?.();
      sugCache.at = 0;
      Library.closeDrawer(); Library.reload();
    };
    foot.append(dr, ds);
  }

  // ============ AGENTS provider ============

  const BUILTIN_AGENTS = [
    { name: "subagent_general", title: "subagent_general",
      desc: "General-purpose subagent — full tool access (read, write, edit, exec). " +
            "Use for multi-step tasks that need to change files or run commands." },
    { name: "subagent_explore", title: "subagent_explore",
      desc: "Read-only subagent for codebase exploration, research and search — " +
            "grep/glob/read/web_search only; cannot modify files." },
  ];

  function agentDirs(cwd, p) {
    const out = [
      { scope: "global", path: p.devinData + "\\agents" },
      { scope: "home·agents", path: p.home + "\\.agents\\agents" },
    ];
    if (cwd) out.push(
      { scope: "project", path: cwd + "\\.devin\\agents" },
      { scope: "project·agents", path: cwd + "\\.agents\\agents" });
    return out;
  }

  async function scanAgents() {
    const p = await paths();
    const items = BUILTIN_AGENTS.map(a => ({
      kind: "agent", builtin: true, ...a,
      scope: "built-in", provKey: "builtin", mtime: 0, fm: {},
      text: a.desc,        // preview shows the description — no file to read
      facets: { scope: "built-in" },
    }));
    const files = ["AGENT.md", "AGENTS.md", "agent.md", "agents.md"];
    for (const d of agentDirs(focusedCwd(), p)) {
      const r = await Bridge.request("fs.list", { dir: d.path }, 8000).catch(() => null);
      for (const en of (r?.entries || [])) {
        let name = "", file = "";
        if (en.dir) {
          for (const fn of files) {
            const fp = d.path + "\\" + en.name + "\\" + fn;
            const ex = await Bridge.request("fs.exists", { path: fp }, 5000).catch(() => null);
            if (ex?.exists) { name = en.name; file = fp; break; }
          }
        } else if (en.name.endsWith(".md")) {
          name = en.name.replace(/\.md$/, ""); file = d.path + "\\" + en.name;
        }
        if (!file) continue;
        const rr = await Bridge.request("fs.read", { path: file }, 8000).catch(() => null);
        const { fm } = parseFm(rr?.text || "");
        items.push({
          kind: "agent", name: fm.name || name, title: fm.name || name,
          desc: fm.description || "", file,
          scope: d.scope, provKey: d.scope.startsWith("project") ? "project" : "global",
          mtime: en.mtime || 0, text: rr?.text ?? null, fm,
          facets: { scope: d.scope.startsWith("project") ? "project" : "global" },
        });
      }
    }
    return items;
  }

  const agentItem = it => {
    const chips = [{ t: it.builtin ? "built-in" : it.scope, cls: "src" }];
    if (it.fm?.model) chips.push({ t: it.fm.model, cls: "mdl", tip: "model" });
    if (it.fm?.["allowed-tools"] || it.fm?.tools)
      chips.push({ t: (it.fm["allowed-tools"] || it.fm.tools).split(",").length + " tools", cls: "trig",
        tip: it.fm["allowed-tools"] || it.fm.tools });
    return {
      title: it.title, desc: it.desc, chips, mtime: it.mtime,
      group: it.builtin ? "built-in profiles" : (it.scope || "custom"),
      search: it.file || "",
    };
  };

  async function agentDrawer(it, body, foot) {
    const meta = [["scope", it.scope]];
    for (const k of ["model", "allowed-tools", "tools", "max-nesting"])
      if (it.fm?.[k]) meta.push([k, it.fm[k], true]);
    if (it.mtime) meta.push(["modified", relTime(it.mtime)]);
    const actions = [item => {
      const b = el("button", "lib-act lib-act-p"); b.innerHTML = I("send") + " delegate";
      b.title = "Ask the focused session to spawn this profile on a task";
      b.onclick = () => {
        const sess = App.panes[App.focused || ""];
        if (!sess?.sessionId)
          return toast("Focus an attached session first — it spawns the subagent", true);
        document.querySelector(".dbtools:not(.hidden)")?.classList.add("hidden");
        sess.composer.input.value =
          `Use the "${item.name}" subagent profile (run_subagent) for this task: `;
        sess.composer.input.focus(); sess.composer.autosize?.();
        toast(`Delegate via ${sess.title || "focused session"} — finish the task line and send`);
      };
      return b;
    }];
    await fileDrawer(it, body, foot, { editable: !it.builtin, extraMeta: meta, actions });
  }

  // ---------- new-file + AI-author tools (skills & agents share) ----------

  function makeTools(kindLabel, fileOf, seed) {
    const box = el("div", "lib-ntools");
    const inp = el("input", "dbt-in lib-newin");
    inp.placeholder = "new " + kindLabel;
    const nb = el("button", "dbt-badge mcp-open", "+ file");
    const ab = el("button", "dbt-badge mcp-open lib-aib", "AI draft");
    nb.onclick = () => create(kindLabel, inp.value, fileOf, seed, false);
    ab.onclick = () => create(kindLabel, inp.value, fileOf, seed, true);
    inp.onkeydown = e => { if (e.key === "Enter") nb.click(); };
    box.append(inp, nb, ab);
    return box;
  }

  async function create(kindLabel, raw, fileOf, seed, ai) {
    const name = slugOf(raw || "");
    const cwd = focusedCwd();
    if (ai) {
      if (!cwd) return toast("Focus a pane with a working directory first", true);
      document.querySelector(".dbtools:not(.hidden)")?.classList.add("hidden");
      return seedAuthoringSession(cwd, `${kindLabel}: ${name || "new"}`, seed(name || "new " + kindLabel));
    }
    if (!name) return toast("name required", true);
    const dest = fileOf(cwd, name);
    if (!dest) return toast("No working directory — focus a pane first", true);
    const text = kindLabel === "skill"
      ? serFm({ name, description: "" }, `# ${name}\n\nDescribe what this skill does and when to use it.\n`)
      : serFm({ name, description: "" }, `You are the ${name} subagent.\n`);
    const r = await Bridge.request("fs.write", { path: dest, content: text }, 15000)
      .catch(e => ({ err: String(e) }));
    if (r?.err) return toast("write: " + r.err, true);
    toast(`Created ${dest}`);
    Library.reload();
  }

  // ---------- registration ----------

  Library.register({
    id: "skills", title: "Skills", icon: "skill", countNoun: "skills",
    subtabs: [{ id: "all", label: "All skills" }, { id: "suggest", label: "Suggest" }],
    facets: v => v === "suggest" ? [] : [
      { id: "src", label: "source" }, { id: "trig", label: "trigger" }],
    scan: scanSkills, item: skillItem, drawer: skillDrawer,
    empty: "no skills found — create one with + file or AI draft",
    tools: () => makeTools("skill",
      (cwd, n) => cwd ? cwd + `\\.devin\\skills\\${n}\\SKILL.md`
        : (paths0.devinData ? paths0.devinData + `\\skills\\${n}\\SKILL.md` : null),
      n => `Create a new Devin skill named "${n}". Write it to .devin/skills/${n}/SKILL.md ` +
        `with YAML frontmatter (name, description) and a tight skill body. Show me the file when done.`),
  });

  Library.register({
    id: "agents", title: "Subagents", icon: "subagent", countNoun: "profiles",
    facets: [{ id: "scope", label: "scope" }],
    scan: scanAgents, item: agentItem, drawer: agentDrawer,
    empty: "no custom subagent profiles found",
    tools: () => makeTools("agent",
      (cwd, n) => cwd ? cwd + `\\.devin\\agents\\${n}.md`
        : (paths0.devinData ? paths0.devinData + `\\agents\\${n}.md` : null),
      n => `Create a custom Devin subagent profile "${n}" at .devin/agents/${n}.md — ` +
        `YAML frontmatter (name, description, optional model/allowed-tools) then the system prompt. ` +
        `Show me the file when done.`),
  });

  return {};
})();

const SkillTools = { open: () => Library.open("skills") };
const SubTools = { open: () => Library.open("agents") };
