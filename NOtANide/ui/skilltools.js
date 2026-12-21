// skilltools.js — Skills and Subagents tabs. One factory drives both:
// scans Devin's skill/agent dirs, lists entries, edits frontmatter+body,
// creates new files, and "Create with AI" opens a session pre-prompted
// to author the definition file itself.
"use strict";

const LibTools = (() => {

  // kind config: where the files live and what the file is called
  const KIND = {
    skill: {
      title: "Skills", file: "SKILL.md", flat: false,
      dirs: cwd => [
        { scope: "global", path: paths0.devinData + "\\skills" },
        ...(cwd ? [{ scope: "project", path: cwd + "\\.devin\\skills" },
                   { scope: "agents", path: cwd + "\\.agents\\skills" },
                   { scope: "claude", path: cwd + "\\.claude\\skills" }] : []),
      ],
      hint: "SKILL.md — name/description/allowed-tools in frontmatter",
      aiPrompt: name => `Create a new Devin skill named "${name}". Write it to the appropriate skills directory for this project (prefer .devin/skills/${name}/SKILL.md). It needs YAML frontmatter with name: and description: fields, then the skill prompt content. Ask yourself what the skill should do from my request, write a tight SKILL.md, and show me the path + content when done.`,
    },
    agent: {
      title: "Subagent profiles", file: "AGENT.md", flat: true,
      dirs: cwd => [
        { scope: "global", path: paths0.devinData + "\\agents" },
        ...(cwd ? [{ scope: "project", path: cwd + "\\.devin\\agents" },
                   { scope: "agents", path: cwd + "\\.agents\\agents" }] : []),
      ],
      hint: "agents/<name>.md or <name>/AGENT.md — model/allowed-tools/max-nesting in frontmatter",
      aiPrompt: name => `Create a custom Devin subagent profile named "${name}". Write it as agents/${name}.md (or .devin/agents/${name}/AGENT.md) with YAML frontmatter: name, description, optionally model and allowed-tools, then the subagent's system prompt. Show me the path + content when done.`,
    },
  };

  let paths0 = {};
  const focusedCwd = () => {
    const s = App.panes[App.focused || Object.keys(App.panes)[0]];
    return s?.cwd || "";
  };
  const fmt = async () => { if (!paths0.devinData) paths0 = (await Bridge.request("paths", {}, 8000).catch(() => ({}))) || {}; };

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

  function make(kind) {
    const K = KIND[kind];
    let root, items = [], editing = null;

    async function scan() {
      await fmt();
      items = [];
      const cwd = focusedCwd();
      for (const d of K.dirs(cwd)) {
        const r = await Bridge.request("fs.list", { dir: d.path }, 8000).catch(() => null);
        for (const en of (r?.entries || [])) {
          if (en.dir) {
            // <name>/SKILL.md or AGENT.md (+accepted variants for agents)
            const files = K.flat
              ? ["AGENT.md", "AGENTS.md", "agent.md", "agents.md"]
              : [K.file];
            for (const fn of files) {
              const p = d.path + "\\" + en.name + "\\" + fn;
              const rr = await Bridge.request("fs.read", { path: p }, 8000).catch(() => null);
              if (rr?.text != null) { items.push({ name: en.name, path: p, scope: d.scope, text: rr.text }); break; }
            }
          } else if (K.flat && en.name.endsWith(".md")) {
            const p = d.path + "\\" + en.name;
            const rr = await Bridge.request("fs.read", { path: p }, 8000).catch(() => null);
            if (rr?.text != null)
              items.push({ name: en.name.replace(/\.md$/, ""), path: p, scope: d.scope, text: rr.text });
          }
        }
      }
    }

    function open() {
      if (!root) build();
      showOverlay(root);
      $("#libRows", root).innerHTML = '<tr><td class="dim">scanning…</td></tr>';
      $("#libEdit", root).classList.add("hidden");
      scan().then(renderRows);
    }

    function build() {
      root = el("div"); root.className = "dbtools hidden";
      root.innerHTML = `
        <div class="dbt-back"></div>
        <div class="dbt-panel" role="dialog" style="width:min(640px,94vw)">
          <div class="dbt-head"><span class="dbt-title">${K.title}</span>
            <span class="dbt-path">${K.hint}</span>
            <button class="dbt-x">×</button></div>
          <div class="dbt-twrap" style="max-height:220px"><table class="dbt-t">
            <thead><tr><th>name</th><th>description</th><th>scope</th><th></th></tr></thead>
            <tbody id="libRows"></tbody></table></div>
          <div class="dbt-add">
            <input id="libNew" class="dbt-in" placeholder="new ${kind} name">
            <button id="libCreate" class="dbt-prune ghost">New file</button>
            <button id="libAi" class="dbt-prune" style="background:var(--accent);border-color:var(--accent);color:#fff">Create with AI</button>
          </div>
          <div id="libEdit" class="hidden">
            <div class="dbt-sec">Editing <span class="dbt-note" id="libPath"></span></div>
            <div class="dbt-add">
              <input id="libName" class="dbt-in" placeholder="name">
              <input id="libDesc" class="dbt-in grow" placeholder="description">
            </div>
            <textarea id="libBody" class="dbt-ta" spellcheck="false"></textarea>
            <div class="dbt-foot">
              <span class="dbt-note">frontmatter + markdown body</span>
              <button id="libSave" class="dbt-prune" style="background:var(--accent);border-color:var(--accent);color:#fff">Save</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(root);
      $(".dbt-back", root).onclick = () => root.classList.add("hidden");
      $(".dbt-x", root).onclick = () => root.classList.add("hidden");
      document.addEventListener("keydown", e => { if (e.key === "Escape" && root && !root.classList.contains("hidden") && !(e.target && e.target.closest && e.target.closest("input,textarea,select"))) root.classList.add("hidden"); });
      $("#libCreate", root).onclick = createFile;
      $("#libAi", root).onclick = createAi;
      $("#libSave", root).onclick = save;
    }

    function renderRows() {
      const tb = $("#libRows", root); tb.innerHTML = "";
      for (const it of items) {
        const { fm } = parseFm(it.text);
        const tr = el("tr");
        tr.style.cursor = "pointer";
        tr.append(el("td", "t", fm.name || it.name),
          el("td", "", (fm.description || "").slice(0, 90)),
          el("td", "", it.scope));
        const open = el("button", "dbt-badge", "edit");
        open.style.cursor = "pointer";
        open.onclick = ev => { ev.stopPropagation(); edit(it); };
        const td = el("td", "r"); td.appendChild(open);
        if (kind === "agent") {
          const del = el("button", "dbt-badge", "delegate");
          del.style.cursor = "pointer"; del.style.marginLeft = "6px";
          del.title = "Ask the focused session to spawn this subagent on a task";
          del.onclick = ev => { ev.stopPropagation(); delegate(it); };
          td.appendChild(del);
        }
        tr.appendChild(td);
        tr.onclick = () => edit(it);
        tb.appendChild(tr);
      }
      if (!items.length)
        tb.innerHTML = `<tr><td colspan="4" class="dim" style="text-align:center">no ${kind}s found</td></tr>`;
    }

    function edit(it) {
      editing = it;
      const { fm, body } = parseFm(it.text);
      $("#libEdit", root).classList.remove("hidden");
      $("#libPath", root).textContent = it.path;
      $("#libName", root).value = fm.name || it.name;
      $("#libDesc", root).value = fm.description || "";
      $("#libBody", root).value = body;
    }

    async function save() {
      if (!editing) return;
      const { fm } = parseFm(editing.text);
      fm.name = $("#libName", root).value.trim() || editing.name;
      fm.description = $("#libDesc", root).value.trim();
      const text = serFm(fm, $("#libBody", root).value);
      const r = await Bridge.request("fs.write", { path: editing.path, content: text }, 15000).catch(e => ({ err: String(e) }));
      if (r?.err) return toast("write: " + r.err, true);
      toast(`Saved ${editing.name}`);
      editing.text = text;
      renderRows();
    }

    // "add agent X as a subagent of the focused session" — the real Devin
    // mechanism: the focused agent spawns run_subagent with this profile.
    // We send it a delegate prompt; it does the actual spawning.
    function delegate(it) {
      const sess = App.panes[App.focused || ""];
      if (!sess || !sess.sessionId) {
        toast("Focus an attached session first — it will spawn the subagent", true);
        return;
      }
      const name = (parseFm(it.text).fm.name) || it.name;
      root.classList.add("hidden");
      sess.composer.input.value =
        `Use the "${name}" subagent profile (run_subagent) for this task: `;
      sess.composer.input.focus();
      sess.composer.autosize();
      toast(`Delegate via ${sess.title || "focused session"} — finish the task line and send`);
    }

    async function createFile() {
      const name = $("#libNew", root).value.trim().replace(/[^a-z0-9-_]/gi, "-").toLowerCase();
      if (!name) return;
      const cwd = focusedCwd();
      const base = cwd ? cwd + "\\.devin\\" + (kind === "skill" ? "skills" : "agents")
        : paths0.devinData + "\\" + (kind === "skill" ? "skills" : "agents");
      const p = K.flat
        ? base + "\\" + name + ".md"
        : base + "\\" + name + "\\" + K.file;
      const text = serFm({ name, description: "" }, kind === "skill"
        ? `# ${name}\n\nDescribe what this skill does and when to use it.\n`
        : `You are the ${name} subagent.\n`);
      const r = await Bridge.request("fs.write", { path: p, content: text }, 15000).catch(e => ({ err: String(e) }));
      if (r?.err) return toast("write: " + r.err, true);
      toast(`Created ${p}`);
      $("#libNew", root).value = "";
      await scan(); renderRows();
      edit(items.find(i => i.path === p) || { name, path: p, text, scope: "project" });
    }

    async function createAi() {
      const name = $("#libNew", root).value.trim().replace(/[^a-z0-9-_]/gi, "-").toLowerCase();
      const cwd = focusedCwd();
      if (!cwd) { toast("Focus a pane with a working directory first", true); return; }
      App.openPane({ cwd, title: `${kind}: ${name || "new"}`, forcePane: true });
      root.classList.add("hidden");
      // wait for attach, then send the authoring prompt
      const started = Date.now();
      const tick = setInterval(() => {
        const sess = Object.values(App.panes).find(s => s.cwd === cwd && !s.sessionId === false);
        const target = Object.values(App.panes).filter(s => s.cwd === cwd).pop();
        if (target?.sessionId || Date.now() - started > 20000) {
          clearInterval(tick);
          if (target?.sessionId) target.send(K.aiPrompt(name || "new-" + kind));
          else toast("session did not attach — prompt not sent", true);
        }
      }, 800);
      toast(`Spawned a session in ${baseName(cwd)} to author the ${kind}`);
    }

    return { open };
  }

  return { make };
})();

const SkillTools = LibTools.make("skill");
const SubTools = LibTools.make("agent");
