// models.js — the Devin model catalog (captured live from session/new
// configOptions) + per-model token pricing used for the $ estimate on
// session cards. Prices are $/1M tokens: input / output / cached input.
// Published Devin list prices where known (marked "list" in the panel);
// family-derived estimates elsewhere (marked "est"). Every price is
// editable — overrides persist to state.json as `modelPrices`.
"use strict";

const Pricing = (() => {
  // [name, model-value] — the exact order Devin's picker serves
  const MODELS = [["Adaptive","adaptive"],["SWE-2","swe-2-high"],["Claude Fable 5.1","claude-fable-5-1-medium"],["Claude Opus 5.5","claude-opus-5-5-medium"],["GPT-6 Astra","gpt-6-astra-medium"],["GPT-6 Sol","gpt-6-sol-medium"],["GPT-6 Luna","gpt-6-luna-medium"],["Gemini 4 Argon","gemini-4-argon-medium"],["Kimi K3","kimi-k3-high"],["GLM-5.2 High","glm-5-2"],["GLM-5.2 High 1M","glm-5-2-1m"],["GLM-5.3","glm-5-3-max"],["Claude Sonnet 5.5","claude-sonnet-5-5-medium"],["Gemini 3.8 Flash","gemini-3-8-flash-medium"],["Claude Opus 4.7","claude-opus-4-7-medium"],["Claude Opus 4.8","claude-opus-4-8-medium"],["Claude Opus 5","claude-opus-5-medium"],["Claude Fable 5","claude-5-fable-medium"],["Claude Sonnet 5","claude-sonnet-5-medium"],["Claude Haiku 5.5","claude-haiku-5-5-medium"],["Gemini 3.5 Flash","gemini-3-5-flash-medium"],["Gemini 3.6 Flash","gemini-3-6-flash-medium"],["Gemini 3.7 Flash","gemini-3-7-flash-medium"],["GPT-5.6 Sol","gpt-5-6-sol-medium"],["GPT-5.6 Terra","gpt-5-6-terra-medium"],["GPT-5.6 Luna","gpt-5-6-luna-medium"],["GPT-6.1 Sol","gpt-6-1-sol-medium"],["Grok 4.6","grok-4-6-medium"],["Grok 4.7","grok-4-7-medium"],["Muse Wonder","muse-wonder-1-0-high"],["GLM-5.3 Flash","glm-5-3-flash-max"],["DeepSeek V4 Flash","deepseek-v4-flash-high"],["DeepSeek V4.1 Flash","deepseek-v4-1-flash-1017-high"],["SWE-1.7","swe-1-7-medium"],["Fusion (Claude Opus 5.5 Medium + SWE-2 Medium)","fusion-claude-opus-5-5-medium-sidekick-swe-2-medium"],["Fusion (Claude Fable 5.1 Medium + SWE-2 Medium)","fusion-claude-fable-5-1-medium-sidekick-swe-2-medium"],["Fusion (GPT-5.6 Sol High Thinking + SWE-2 Medium)","fusion-gpt-5-6-sol-high-sidekick-swe-2-medium"],["Fusion (Claude Opus 5 High + SWE-2 Medium)","fusion-claude-opus-5-high-sidekick-swe-2-medium"],["Fusion (Claude Sonnet 5.5 High + SWE-2 Medium)","fusion-claude-sonnet-5-5-high-sidekick-swe-2-medium"],["Fusion (GPT-6 Astra High Thinking + SWE-2 Medium)","fusion-gpt-6-astra-high-sidekick-swe-2-medium"],["Fusion (GPT-6 Sol High Thinking + SWE-2 Medium)","fusion-gpt-6-sol-high-sidekick-swe-2-medium"],["Fusion (GPT-6.1 Sol High Thinking + SWE-2 Medium)","fusion-gpt-6-1-sol-high-sidekick-swe-2-medium"],["Fusion (Claude Opus 5.5 Medium + GPT-5.6 Luna High Thinking)","fusion-claude-opus-5-5-medium-sidekick-gpt-5-6-luna-high"],["Fusion (Claude Fable 5.1 Medium + GPT-5.6 Luna High Thinking)","fusion-claude-fable-5-1-medium-sidekick-gpt-5-6-luna-high"],["Fusion (GPT-5.6 Sol High Thinking + GPT-5.6 Luna High Thinking)","fusion-gpt-5-6-sol-high-sidekick-gpt-5-6-luna-high"],["Fusion (Claude Opus 5 High + GPT-5.6 Luna High Thinking)","fusion-claude-opus-5-high-sidekick-gpt-5-6-luna-high"],["Fusion (Claude Sonnet 5.5 High + GPT-5.6 Luna High Thinking)","fusion-claude-sonnet-5-5-high-sidekick-gpt-5-6-luna-high"],["Fusion (GPT-6 Astra High Thinking + GPT-5.6 Luna High Thinking)","fusion-gpt-6-astra-high-sidekick-gpt-5-6-luna-high"],["Fusion (GPT-6 Sol High Thinking + GPT-5.6 Luna High Thinking)","fusion-gpt-6-sol-high-sidekick-gpt-5-6-luna-high"],["Fusion (GPT-6.1 Sol High Thinking + GPT-5.6 Luna High Thinking)","fusion-gpt-6-1-sol-high-sidekick-gpt-5-6-luna-high"],["Fusion (Claude Opus 5.5 Medium + GPT-6 Luna High Thinking)","fusion-claude-opus-5-5-medium-sidekick-gpt-6-luna-high"],["Fusion (Claude Fable 5.1 Medium + GPT-6 Luna High Thinking)","fusion-claude-fable-5-1-medium-sidekick-gpt-6-luna-high"],["Fusion (GPT-5.6 Sol High Thinking + GPT-6 Luna High Thinking)","fusion-gpt-5-6-sol-high-sidekick-gpt-6-luna-high"],["Fusion (Claude Opus 5 High + GPT-6 Luna High Thinking)","fusion-claude-opus-5-high-sidekick-gpt-6-luna-high"],["Fusion (Claude Sonnet 5.5 High + GPT-6 Luna High Thinking)","fusion-claude-sonnet-5-5-high-sidekick-gpt-6-luna-high"],["Fusion (GPT-6 Astra High Thinking + GPT-6 Luna High Thinking)","fusion-gpt-6-astra-high-sidekick-gpt-6-luna-high"],["Fusion (GPT-6 Sol High Thinking + GPT-6 Luna High Thinking)","fusion-gpt-6-sol-high-sidekick-gpt-6-luna-high"],["Fusion (GPT-6.1 Sol High Thinking + GPT-6 Luna High Thinking)","fusion-gpt-6-1-sol-high-sidekick-gpt-6-luna-high"],["Fusion (Claude Opus 5.5 Medium + GLM-5.2 High)","fusion-claude-opus-5-5-medium-sidekick-glm-5-2"],["Fusion (Claude Fable 5.1 Medium + GLM-5.2 High)","fusion-claude-fable-5-1-medium-sidekick-glm-5-2"],["Fusion (GPT-5.6 Sol High Thinking + GLM-5.2 High)","fusion-gpt-5-6-sol-high-sidekick-glm-5-2"],["Fusion (Claude Opus 5 High + GLM-5.2 High)","fusion-claude-opus-5-high-sidekick-glm-5-2"],["Fusion (Claude Sonnet 5.5 High + GLM-5.2 High)","fusion-claude-sonnet-5-5-high-sidekick-glm-5-2"],["Fusion (GPT-6 Astra High Thinking + GLM-5.2 High)","fusion-gpt-6-astra-high-sidekick-glm-5-2"],["Fusion (GPT-6 Sol High Thinking + GLM-5.2 High)","fusion-gpt-6-sol-high-sidekick-glm-5-2"],["Fusion (GPT-6.1 Sol High Thinking + GLM-5.2 High)","fusion-gpt-6-1-sol-high-sidekick-glm-5-2"],["Fusion (Claude Opus 5.5 Medium + GPT-5.6 Sol High Thinking)","fusion-claude-opus-5-5-medium-sidekick-gpt-5-6-sol-high"],["Fusion (Claude Fable 5.1 Medium + GPT-5.6 Sol High Thinking)","fusion-claude-fable-5-1-medium-sidekick-gpt-5-6-sol-high"],["Fusion (Claude Opus 5 High + GPT-5.6 Sol High Thinking)","fusion-claude-opus-5-high-sidekick-gpt-5-6-sol-high"],["Fusion (Claude Sonnet 5.5 High + GPT-5.6 Sol High Thinking)","fusion-claude-sonnet-5-5-high-sidekick-gpt-5-6-sol-high"],["Fusion (GPT-6 Astra High Thinking + GPT-5.6 Sol High Thinking)","fusion-gpt-6-astra-high-sidekick-gpt-5-6-sol-high"],["Fusion (GPT-6 Sol High Thinking + GPT-5.6 Sol High Thinking)","fusion-gpt-6-sol-high-sidekick-gpt-5-6-sol-high"],["Fusion (GPT-6.1 Sol High Thinking + GPT-5.6 Sol High Thinking)","fusion-gpt-6-1-sol-high-sidekick-gpt-5-6-sol-high"],["Fusion (Claude Opus 5.5 Medium + SWE-2 High)","fusion-claude-opus-5-5-medium-sidekick-swe-2-high"],["Fusion (Claude Fable 5.1 Medium + SWE-2 High)","fusion-claude-fable-5-1-medium-sidekick-swe-2-high"],["Fusion (GPT-5.6 Sol High Thinking + SWE-2 High)","fusion-gpt-5-6-sol-high-sidekick-swe-2-high"],["Fusion (Claude Opus 5 High + SWE-2 High)","fusion-claude-opus-5-high-sidekick-swe-2-high"],["Fusion (Claude Sonnet 5.5 High + SWE-2 High)","fusion-claude-sonnet-5-5-high-sidekick-swe-2-high"],["Fusion (GPT-6 Astra High Thinking + SWE-2 High)","fusion-gpt-6-astra-high-sidekick-swe-2-high"],["Fusion (GPT-6 Sol High Thinking + SWE-2 High)","fusion-gpt-6-sol-high-sidekick-swe-2-high"],["Fusion (GPT-6.1 Sol High Thinking + SWE-2 High)","fusion-gpt-6-1-sol-high-sidekick-swe-2-high"],["Fusion (Claude Opus 5.5 Medium + Claude Sonnet 5.5 Medium)","fusion-claude-opus-5-5-medium-sidekick-claude-sonnet-5-5-medium"],["Fusion (Claude Fable 5.1 Medium + Claude Sonnet 5.5 Medium)","fusion-claude-fable-5-1-medium-sidekick-claude-sonnet-5-5-medium"],["Fusion (GPT-5.6 Sol High Thinking + Claude Sonnet 5.5 Medium)","fusion-gpt-5-6-sol-high-sidekick-claude-sonnet-5-5-medium"],["Fusion (Claude Opus 5 High + Claude Sonnet 5.5 Medium)","fusion-claude-opus-5-high-sidekick-claude-sonnet-5-5-medium"],["Fusion (GPT-6 Astra High Thinking + Claude Sonnet 5.5 Medium)","fusion-gpt-6-astra-high-sidekick-claude-sonnet-5-5-medium"],["Fusion (GPT-6 Sol High Thinking + Claude Sonnet 5.5 Medium)","fusion-gpt-6-sol-high-sidekick-claude-sonnet-5-5-medium"],["Fusion (GPT-6.1 Sol High Thinking + Claude Sonnet 5.5 Medium)","fusion-gpt-6-1-sol-high-sidekick-claude-sonnet-5-5-medium"],["Fusion (Claude Opus 5.5 Medium + Claude Haiku 5.5 Medium)","fusion-claude-opus-5-5-medium-sidekick-claude-haiku-5-5-medium"],["Fusion (Claude Fable 5.1 Medium + Claude Haiku 5.5 Medium)","fusion-claude-fable-5-1-medium-sidekick-claude-haiku-5-5-medium"],["Fusion (GPT-5.6 Sol High Thinking + Claude Haiku 5.5 Medium)","fusion-gpt-5-6-sol-high-sidekick-claude-haiku-5-5-medium"],["Fusion (Claude Opus 5 High + Claude Haiku 5.5 Medium)","fusion-claude-opus-5-high-sidekick-claude-haiku-5-5-medium"],["Fusion (Claude Sonnet 5.5 High + Claude Haiku 5.5 Medium)","fusion-claude-sonnet-5-5-high-sidekick-claude-haiku-5-5-medium"],["Fusion (GPT-6 Astra High Thinking + Claude Haiku 5.5 Medium)","fusion-gpt-6-astra-high-sidekick-claude-haiku-5-5-medium"],["Fusion (GPT-6 Sol High Thinking + Claude Haiku 5.5 Medium)","fusion-gpt-6-sol-high-sidekick-claude-haiku-5-5-medium"],["Fusion (GPT-6.1 Sol High Thinking + Claude Haiku 5.5 Medium)","fusion-gpt-6-1-sol-high-sidekick-claude-haiku-5-5-medium"],["Claude Opus 4.6","claude-opus-4-6"],["Claude Opus 4.6 Thinking","claude-opus-4-6-thinking"],["Claude Opus 4.6 1M","claude-opus-4-6-1m"],["Claude Opus 4.6 Thinking 1M","claude-opus-4-6-thinking-1m"],["GPT-5.4","gpt-5-4-none"],["GPT-5.5","gpt-5-5-low"],["GPT-5.4 Mini","gpt-5-4-mini-low"],["Claude Sonnet 4.6","claude-sonnet-4-6"],["Claude Sonnet 4.6 Thinking","claude-sonnet-4-6-thinking"],["Claude Sonnet 4.6 1M","claude-sonnet-4-6-1m"],["Claude Sonnet 4.6 Thinking 1M","claude-sonnet-4-6-thinking-1m"],["Kimi K2.6","kimi-k2-6"],["Kimi K2.7","kimi-k2-7"],["Nemotron 3 Ultra","nemotron-3-ultra-high"],["SWE-1.6","swe-1-6"],["DeepSeek V4 Pro","deepseek-v4-pro-high"]];

  // Family defaults, $/1M tokens — {i input, o output, c cached-input}.
  // src: 'list' = published Devin list price, 'est' = family-derived guess.
  // Longest-prefix match on the model value wins.
  const FAMILIES = [
    ["adaptive",          { i: .50,  o: 2,    c: .10,  src: "list" }], // docs.devin.ai/desktop/models
    ["swe-2",             { i: 3,    o: 15,   c: .30,  src: "list" }],
    ["swe-1-7",           { i: 1.50, o: 6,    c: .15,  src: "est" }],
    ["swe-1-6",           { i: .75,  o: 3,    c: .075, src: "est" }],
    ["claude-fable",      { i: 10,   o: 50,   c: 1,    src: "list" }],
    ["claude-5-fable",    { i: 10,   o: 50,   c: 1,    src: "list" }],
    ["claude-opus",       { i: 5,    o: 25,   c: .50,  src: "list" }],
    ["claude-sonnet",     { i: 3,    o: 15,   c: .30,  src: "list" }],
    ["claude-haiku",      { i: 1,    o: 5,    c: .10,  src: "list" }],
    ["gemini-4-argon",    { i: 4,    o: 20,   c: .20,  src: "list" }],
    ["gemini",            { i: 1.50, o: 7.50, c: .15,  src: "list" }], // flash list
    ["gpt-5-4-mini",      { i: .25,  o: 2,    c: .025, src: "est" }],
    ["gpt-5",             { i: 1.25, o: 10,   c: .125, src: "est" }],
    ["gpt-6",             { i: 2.50, o: 15,   c: .25,  src: "est" }],
    ["grok",              { i: 3,    o: 15,   c: .30,  src: "est" }],
    ["kimi",              { i: .60,  o: 2.50, c: .06,  src: "est" }],
    ["glm",               { i: .60,  o: 2.20, c: .06,  src: "est" }],
    ["deepseek",          { i: .40,  o: 1.60, c: .04,  src: "est" }],
    ["nemotron",          { i: .30,  o: 1,    c: .03,  src: "est" }],
    ["muse",              { i: 1,    o: 4,    c: .10,  src: "est" }],
  ];
  const GENERIC = { i: 1, o: 4, c: .10, src: "est" };

  function familyOf(value) {
    let v = value || "";
    // fusion bills at the lead model's rate + sidekick dims; use the lead
    if (v.startsWith("fusion-")) {
      const lead = v.slice(7).split("-sidekick-")[0];
      v = lead || v;
    }
    // opus "fast mode" is 2× list
    if (v.includes("-fast")) {
      const f = FAMILIES.find(([p]) => p === "claude-opus")[1];
      return { i: f.i * 2, o: f.o * 2, c: f.c * 2, src: "list" };
    }
    let best = null;
    for (const [p, f] of FAMILIES)
      if (v.startsWith(p) && (!best || p.length > best[0].length)) best = [p, f];
    return best ? best[1] : GENERIC;
  }

  // merged view: user override (state.modelPrices[value]) > family default
  function of(value) {
    const ov = (App.modelPrices || {})[value];
    const d = familyOf(value);
    return ov ? { i: ov.i ?? d.i, o: ov.o ?? d.o, c: ov.c ?? d.c, src: "you" }
              : { ...d };
  }

  // token-priced $ estimate for a session's aggregate stats
  function cost(modelValue, tokIn, tokOut, tokCache) {
    if (!tokIn && !tokOut && !tokCache) return 0;
    const p = of(modelValue);
    return (tokIn / 1e6) * p.i + (tokOut / 1e6) * p.o + (tokCache / 1e6) * p.c;
  }

  const nameOf = v => (MODELS.find(m => m[1] === v) || [v])[0];

  // ---------- settings panel ----------
  let root, filter = "";

  function open() {
    if (!root) build();
    showOverlay(root);
    renderRows();
    root.querySelector("#prcSearch").focus();
  }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="dbt-panel" role="dialog" aria-label="Agent pricing" style="width:min(720px,95vw)">
        <div class="dbt-head"><span class="dbt-title">Agent pricing</span>
          <span class="dbt-path">$/1M tokens — Devin list prices where published; "est" rows are editable guesses</span>
          <button class="dbt-refresh" id="prcReset" title="Reset every model to defaults">${I('restart')} all</button>
          <button class="dbt-x">${I('x')}</button></div>
        <div class="dbt-sec">Fallback <span class="dbt-note">sessions with real billed ACU still price via ACU</span></div>
        <div class="prc-acu"><label>$/ACU <input id="prcAcu" class="dbt-in prc-num" type="number" step="0.05" min="0"></label>
          <span class="dbt-note">pay-go $2.25 · Teams $2.00</span></div>
        <div class="dbt-sec">Models
          <input id="prcSearch" class="dbt-in mcp-filter" placeholder="filter 112 models…"></div>
        <div class="dbt-twrap" style="max-height:52vh"><table class="dbt-t prc-t">
          <thead><tr><th>Model</th><th>Input</th><th>Output</th><th>Cached</th><th></th></tr></thead>
          <tbody id="prcRows"></tbody></table></div>
        <div class="dbt-sec"><span class="dbt-note">cost on cards = Σ(in×$in + out×$out + cache×$cache) of the
          session's tokens · fusion rows bill at the lead model's rate</span></div>
      </div>`;
    document.body.appendChild(root);
    root.querySelector(".dbt-back").onclick = () => root.classList.add("hidden");
    root.querySelector(".dbt-x").onclick = () => root.classList.add("hidden");
    root.querySelector("#prcSearch").oninput = e => { filter = e.target.value.toLowerCase(); renderRows(); };
    root.querySelector("#prcReset").onclick = () => {
      App.modelPrices = {}; App.saveSoon(); renderRows(); App.renderEmpty();
      toast("All model prices reset to defaults");
    };
    const acu = root.querySelector("#prcAcu");
    acu.value = (App.acuPrice ?? 2.25).toFixed(2);
    acu.onchange = () => {
      const n = parseFloat(acu.value);
      if (n >= 0 && n < 100) { App.acuPrice = n; App.saveSoon(); App.renderEmpty(); }
      else acu.value = (App.acuPrice ?? 2.25).toFixed(2);
    };
  }

  function renderRows() {
    const tb = root.querySelector("#prcRows");
    tb.innerHTML = "";
    // every picker model + any extra model values sessions actually use
    const extra = new Set();
    for (const r of Sidebar.rows || []) if (r.model && !MODELS.some(m => m[1] === r.model)) extra.add(r.model);
    const list = [...MODELS, ...[...extra].map(v => [v, v])];
    for (const [name, value] of list) {
      if (filter && !name.toLowerCase().includes(filter) && !value.includes(filter)) continue;
      const p = of(value), d = familyOf(value);
      const tr = el("tr", "prc-row" + (p.src === "you" ? " over" : ""));
      tr.innerHTML = `<td class="prc-name" title="${esc(value)}">${esc(name)}</td>` +
        `<td><input class="dbt-in prc-num" data-k="i" value="${p.i}"></td>` +
        `<td><input class="dbt-in prc-num" data-k="o" value="${p.o}"></td>` +
        `<td><input class="dbt-in prc-num" data-k="c" value="${p.c}"></td>` +
        `<td class="prc-src" title="${p.src === "you" ? "your override — default was " + d.i + "/" + d.o + "/" + d.c
            : p.src === "list" ? "published Devin list price" : "estimate — set your own"}">${p.src}</td>`;
      for (const inp of tr.querySelectorAll("input")) {
        inp.onchange = () => {
          const n = parseFloat(inp.value);
          if (!(n >= 0 && n < 1000)) { inp.value = of(value)[inp.dataset.k]; return; }
          const cur = of(value);
          const nv = { i: cur.i, o: cur.o, c: cur.c };
          nv[inp.dataset.k] = n;
          (App.modelPrices ||= {})[value] = nv;
          App.saveSoon(); App.renderEmpty();
          tr.classList.add("over");
          tr.querySelector(".prc-src").textContent = "you";
        };
        inp.onkeydown = e => e.stopPropagation();
      }
      tb.appendChild(tr);
    }
  }

  return { MODELS, familyOf, of, cost, nameOf, open };
})();
