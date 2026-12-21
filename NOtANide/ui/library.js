// library.js — the Library hub: one overlay hosting Skills / Subagents /
// MCP as tabs on a shared chrome (search · sort · facet chips · card grid ·
// detail drawer). Providers own data + drawer content; the shell owns chrome.
//
// Provider interface (Library.register):
//   id, title, icon                     — tab identity
//   subtabs?: [{id,label}]              — optional pills under the toolbar
//   scan(view)  -> Promise<items[]>     — items for the active subtab
//   item(it)    -> {title, desc, chips:[{t,cls?,tip?}], icon?:html|imgUrl,
//                   group?:label, groupKey?, mtime?, search?, badges?}
//   drawer(it, bodyEl, footEl)          — fill the detail drawer
//   sorts?: [{id,label,cmp(a,b)}]       — extra sort orders (name/source/recent built in)
//   facets?: [{id,label}]               — chip set labels; item.facets->{setId:v}
//   topDom?(view)->el, bottomDom?(view)->el — extra sections above/below grid
//   onSearch(q), onRefresh(), empty?:text — optional hooks
"use strict";

const Library = (() => {
  const provs = [];              // registered providers, tab order
  let root, active = null, prov = null, view = "";
  let items = [], q = "", sortId = "", facetSel = {}, openItem = null;

  // ---------- small shared helpers ----------

  const hueOf = s => {
    let h = 0;
    for (const c of String(s || "")) h = (h * 31 + c.charCodeAt(0)) & 0xffff;
    return h % 360;
  };

  function avatar(name, icon) {
    if (icon && /^https?:/i.test(icon)) {
      const im = el("img", "lib-avimg");
      im.src = icon; im.loading = "lazy"; im.alt = "";
      im.onerror = () => { im.replaceWith(letterAv(name)); };
      return im;
    }
    if (icon) { const d = el("div", "lib-av lib-avic"); d.innerHTML = icon; return d; }
    return letterAv(name);
  }
  function letterAv(name) {
    const d = el("div", "lib-av");
    d.style.background = `hsl(${hueOf(name)},38%,26%)`;
    d.textContent = (String(name || "?").trim()[0] || "?").toUpperCase();
    return d;
  }

  const chip = (c) => {
    const b = el("span", "lib-chip" + (c.cls ? " " + c.cls : ""), c.t);
    if (c.tip) b.title = c.tip;
    return b;
  };

  // link chip that respects the built-in-vs-external link setting
  const link = (url, label) => {
    const b = el("button", "lib-link");
    b.innerHTML = I("share") + "<span>" + esc(label) + "</span>";
    b.title = url;
    b.onclick = () => Bridge.request("browser.open", { url }).catch(() => { });
    return b;
  };

  const kv = (k, v, mono) => {
    const d = el("div", "mcp-kv");
    d.append(el("span", "mcp-k", k), el("span", "mcp-v" + (mono ? " mono" : ""), v ?? "—"));
    return d;
  };

  // ---------- openGraph banner (lazy, cached) ----------
  // Registry servers have icons but no screenshots — for entries with a repo
  // URL, fetch the page once and lift <meta property="og:image"> as the
  // drawer banner. In-memory + persisted cache; failures negative-cache.
  const ogMem = {};
  async function ogBanner(hostEl, url) {
    if (!url) return;
    const lib = (App.lib = App.lib || {});
    lib.og = lib.og || {};
    let src = ogMem[url] !== undefined ? ogMem[url] : lib.og[url];
    if (src === undefined) {
      const r = await Bridge.request("http.get", { url }, 20000).catch(() => null);
      const body = r?.result?.body || "";
      const m = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(body)
        || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(body);
      src = m ? m[1] : null;
      ogMem[url] = src;
      if (src) { lib.og[url] = src; App.saveSoon?.(); }
    }
    if (!src) return;
    const img = el("img", "lib-ogimg");
    img.src = src; img.alt = ""; img.loading = "lazy";
    img.onerror = () => img.remove();
    hostEl.prepend(img);
  }

  // ---------- shell ----------

  function register(p) { provs.push(p); }

  function open(id) {
    if (!root) build();
    active = id || active || provs[0]?.id;
    prov = provs.find(p => p.id === active) || provs[0];
    view = prov.subtabs?.[0]?.id || "";
    sortId = localStorage.getItem("lib_sort_" + prov.id) || prov.sorts?.[0]?.id || "source";
    facetSel = {};
    q = "";
    showOverlay(root);
    paintTabs();
    $("#libQ", root).value = "";
    reload();
  }

  function build() {
    root = el("div"); root.className = "dbtools hidden";
    root.innerHTML = `
      <div class="dbt-back"></div>
      <div class="lib-panel" role="dialog" aria-label="Library">
        <div class="dbt-head lib-hd">
          <div class="lib-tabs" id="libTabs"></div>
          <div class="grow"></div>
          <button class="dbt-x">${I('x')}</button>
        </div>
        <div class="lib-tools">
          <input id="libQ" class="dbt-in lib-q" placeholder="search…" spellcheck="false">
          <select id="libSort" class="dbt-in lib-sort" title="Sort"></select>
          <div class="lib-fchips" id="libFchips"></div>
          <div class="grow"></div>
          <div id="libToolBtns" class="lib-tbtns"></div>
          <button class="dbt-refresh" id="libRefresh" title="Rescan">${I('refresh')}</button>
        </div>
        <div class="lib-subtabs hidden" id="libSubs"></div>
        <div class="lib-body" id="libBody">
          <div id="libTop"></div>
          <div class="lib-grid" id="libGrid"></div>
          <div id="libBottom"></div>
          <div class="lib-count" id="libCount"></div>
        </div>
        <div class="lib-drawer hidden" id="libDrawer">
          <div class="lib-dw-hd" id="libDwHd"></div>
          <div class="lib-dw-body" id="libDwBody"></div>
          <div class="lib-dw-foot" id="libDwFoot"></div>
        </div>
      </div>`;
    document.body.appendChild(root);
    const hide = () => root.classList.add("hidden");
    $(".dbt-back", root).onclick = hide;
    $(".dbt-x", root).onclick = hide;
    $("#libRefresh", root).onclick = () => { prov.onRefresh ? prov.onRefresh() : reload(); };
    $("#libQ", root).oninput = () => {
      q = $("#libQ", root).value.trim().toLowerCase();
      const handled = prov.onSearch?.(q);
      if (!handled) renderGrid();
    };
    $("#libSort", root).onchange = () => {
      sortId = $("#libSort", root).value;
      localStorage.setItem("lib_sort_" + prov.id, sortId);
      renderGrid();
    };
  }

  function paintTabs() {
    const tb = $("#libTabs", root); tb.innerHTML = "";
    for (const p of provs) {
      const b = el("button", "lib-tab" + (p.id === prov.id ? " on" : ""));
      b.innerHTML = (p.icon ? I(p.icon) : "") + "<span>" + esc(p.title) + "</span>";
      b.onclick = () => { if (p.id !== prov.id) open(p.id); };
      tb.appendChild(b);
    }
    // subtabs
    const st = $("#libSubs", root);
    st.innerHTML = "";
    st.classList.toggle("hidden", !(prov.subtabs?.length > 1));
    for (const s of prov.subtabs || []) {
      const b = el("button", "lib-sub" + (s.id === view ? " on" : ""), s.label);
      b.onclick = () => {
        if (s.id === view) return;
        view = s.id;
        q = ""; $("#libQ", root).value = "";   // each subtab is a different dataset
        closeDrawer(); paintSubs(); reload();
      };
      st.appendChild(b);
    }
    // sort options
    const so = $("#libSort", root); so.innerHTML = "";
    const sorts = prov.sorts || [
      { id: "source", label: "Source" },
      { id: "name", label: "Name" },
      { id: "recent", label: "Recently modified" },
    ];
    for (const s of sorts) {
      const o = el("option", "", s.label); o.value = s.id; so.appendChild(o);
    }
    so.value = sortId;
    // provider toolbar extras
    const tbb = $("#libToolBtns", root); tbb.innerHTML = "";
    const ex = prov.tools?.();
    if (ex) tbb.appendChild(ex);
  }
  function paintSubs() {
    $$("#libSubs .lib-sub", root).forEach((b, i) =>
      b.classList.toggle("on", prov.subtabs[i].id === view));
  }

  let reloadGen = 0;
  async function reload() {
    const gen = ++reloadGen;      // racing reloads (open+subtab click) can't land out of order
    closeDrawer();
    const grid = $("#libGrid", root);
    grid.innerHTML = `<div class="lib-loading"><div class="shimmer-block"></div><div class="shimmer-block" style="width:72%"></div></div>`;
    const res = (await prov.scan(view).catch(e => (toast("scan: " + (e.message || e), true), []))) || [];
    if (gen !== reloadGen) return;
    items = res;
    paintTabs();
    renderGrid();
  }
  function refresh() { if (root && !root.classList.contains("hidden")) renderGrid(); }

  // ---------- grid ----------

  function metaOf(it) {
    const m = prov.item(it) || {};
    m.title = m.title || "—";
    return m;
  }

  function visible() {
    let list = items;
    if (q) list = list.filter(it => {
      const m = metaOf(it);
      const hay = (m.title + " " + (m.desc || "") + " " + (m.search || "") + " " +
        (m.chips || []).map(c => c.t).join(" ")).toLowerCase();
      return hay.includes(q);
    });
    for (const [set, v] of Object.entries(facetSel)) {
      if (!v) continue;
      list = list.filter(it => (it.facets || {})[set] === v);
    }
    const s = (prov.sorts || []).find(x => x.id === sortId);
    if (s?.cmp) list = [...list].sort(s.cmp);
    else if (sortId === "name")
      list = [...list].sort((a, b) => metaOf(a).title.localeCompare(metaOf(b).title));
    else if (sortId === "recent")
      list = [...list].sort((a, b) => (metaOf(b).mtime || 0) - (metaOf(a).mtime || 0));
    else if (sortId === "source" || !sortId)
      // cluster by group label — stable, so provider scan order survives
      // within each group; prevents the same header repeating non-contiguously
      list = [...list].sort((a, b) =>
        String(metaOf(a).group ?? "").localeCompare(String(metaOf(b).group ?? "")));
    return list;
  }

  function paintFacets(list) {
    const box = $("#libFchips", root); box.innerHTML = "";
    const fsets = typeof prov.facets === "function" ? prov.facets(view) : prov.facets;
    if (!fsets?.length) return;
    for (const f of fsets) {
      const counts = {};
      for (const it of list) {
        const v = (it.facets || {})[f.id];
        if (v) counts[v] = (counts[v] || 0) + 1;
      }
      const ents = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      if (!ents.length) continue;
      const lbl = el("span", "lib-fl", f.label + ":");
      box.appendChild(lbl);
      const mk = (val, label) => {
        const b = el("button", "lib-fc" + (facetSel[f.id] === val ? " on" : ""), label);
        b.onclick = () => {
          facetSel[f.id] = facetSel[f.id] === val ? "" : val;
          renderGrid();
        };
        box.appendChild(b);
      };
      mk("", "all");
      for (const [v, n] of ents.slice(0, 12)) mk(v, v + " " + n);
      if (ents.length) box.appendChild(el("span", "lib-fsep"));
    }
  }

  function renderGrid() {
    const grid = $("#libGrid", root);
    const list = visible();
    paintFacets(items);
    grid.innerHTML = "";
    $("#libCount", root).textContent =
      `${list.length}${q ? " of " + items.length : ""} ${prov.countNoun || "items"}`;

    // extra provider sections
    const top = $("#libTop", root); top.innerHTML = "";
    const bot = $("#libBottom", root); bot.innerHTML = "";
    const td = prov.topDom?.(view); if (td) top.appendChild(td);
    const bd = prov.bottomDom?.(view); if (bd) bot.appendChild(bd);

    if (!list.length) {
      const em = typeof prov.empty === "function" ? prov.empty(view) : prov.empty;
      grid.innerHTML = `<div class="lib-empty">${esc(q ? `no matches for "${q}"` : (em || "nothing here"))}</div>`;
      return;
    }
    let lastGroup = null;
    const useGroups = sortId === "source" || !sortId;
    for (const it of list) {
      const m = metaOf(it);
      const g = useGroups ? (m.group ?? "") : "";
      if (useGroups && g !== lastGroup) {
        lastGroup = g;
        if (g) grid.appendChild(el("div", "lib-gh", g));
      }
      const card = el("div", "lib-card");
      card.appendChild(avatar(m.title, m.icon));
      const body = el("div", "lib-cb");
      const tt = el("div", "lib-ct");
      tt.appendChild(el("span", "lib-tn", m.title));
      for (const bdg of m.badges || []) tt.appendChild(el("span", "lib-badge " + (bdg.cls || ""), bdg.t));
      body.appendChild(tt);
      if (m.desc) body.appendChild(el("div", "lib-cd", m.desc));
      if (m.chips?.length) {
        const cc = el("div", "lib-cc");
        for (const c of m.chips) cc.appendChild(chip(c));
        body.appendChild(cc);
      }
      card.appendChild(body);
      card.onclick = () => openDrawer(it, m);
      grid.appendChild(card);
    }
  }

  // ---------- detail drawer ----------

  function openDrawer(it, m) {
    openItem = it;
    m = m || metaOf(it);
    const dw = $("#libDrawer", root);
    dw.classList.remove("hidden");
    $("#libBody", root).classList.add("lib-narrow");
    const hd = $("#libDwHd", root); hd.innerHTML = "";
    hd.appendChild(avatar(m.title, m.icon));
    const hb = el("div", "lib-dw-tb");
    hb.appendChild(el("div", "lib-dw-t", m.title));
    if (m.chips?.length) {
      const cc = el("div", "lib-cc");
      for (const c of m.chips) cc.appendChild(chip(c));
      hb.appendChild(cc);
    }
    hd.appendChild(hb);
    const x = el("button", "dbt-x lib-dw-x"); x.innerHTML = I("x");
    x.onclick = closeDrawer;
    hd.appendChild(x);
    const body = $("#libDwBody", root), foot = $("#libDwFoot", root);
    body.innerHTML = ""; foot.innerHTML = "";
    prov.drawer(it, body, foot);
  }
  function closeDrawer() {
    openItem = null;
    $("#libDrawer", root)?.classList.add("hidden");
    $("#libBody", root)?.classList.remove("lib-narrow");
  }
  // providers call after mutating an open item to repaint card+drawer
  function redrawOpen() { renderGrid(); }

  // Progressive pushes carry the pushing provider + view. Anything else is
  // stale by definition — a background crawl (e.g. the MCP registry walk,
  // minutes long) must not clobber the grid after the user switches tabs,
  // even though its own provider-internal gen/view guards still pass.
  function setItems(list, provId, viewId) {
    if (provId && prov && provId !== prov.id) return;
    if (viewId && viewId !== view) return;
    items = list || []; renderGrid();
  }
  const isOpen = () => root && !root.classList.contains("hidden");

  return { register, open, refresh, reload, redrawOpen, closeDrawer, setItems, isOpen,
           avatar, chip, link, kv, ogBanner, hueOf };
})();
