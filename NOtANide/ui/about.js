// about.js — the About overlay: a living mosaic of archetyped panes (code,
// terminal, chat) splitting and merging behind a glass info card — the app's
// own layout algorithm as art. Cursor parallax glow, split flashes, particles.
"use strict";

const About = {
  _raf: 0,
  _typer: 0,
  _root: null,
  _step: 0,
  _mx: -1e4, _my: -1e4,
  _gx: 0, _gy: 0,

  HUES: ["#5b8dd9", "#4ec98a", "#b48ce8", "#d8a04a", "#e0605e", "#8ad4d0"],
  PHRASES: [
    "no Electron · no V8 ceiling",
    "ACP JSON-RPC, straight to devin.exe",
    "your panes · your sessions · your rules",
    "the 4 GB crash that started all this? gone",
  ],

  open() {
    if ($("#about")) return;
    const root = el("div", ""); root.id = "about";
    root.innerHTML = `
      <canvas id="abCv"></canvas>
      <div class="ab-card">
        <div class="ab-logo" id="abLogo" title="go ahead, click it"><svg class="logo" viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="21" rx="5.5" fill="#12151d" stroke="#2c3a55"/><rect x="5" y="5" width="8" height="8" rx="1.8" fill="#242b3c"/><rect x="14" y="5" width="5" height="8" rx="1.6" fill="#5b8dd9" class="lg-dot"/><rect x="5" y="14" width="8" height="5" rx="1.6" fill="#242b3c"/><rect x="14" y="14" width="5" height="5" rx="1.6" fill="#39415a"/></svg><span class="ab-wm">NO<b>t</b>A<b>N</b>ide</span></div>
        <div class="ab-tag">a Devin agent console — without the 4 GB ceiling</div>
        <div class="ab-type"><span id="abType"></span><i class="ab-cur"></i></div>
        <div class="ab-meta">
          <div><span>engine</span><b id="abDevin">devin —</b></div>
          <div><span>shell</span><b>WPF · .NET 9 · WebView2 <i id="abWv"></i> · vanilla JS</b></div>
          <div><span>protocol</span><b>ACP JSON-RPC — no Electron, no embedded V8 heap</b></div>
          <div><span>data</span><b>sessions.db shared with Devin · %APPDATA%\\NOtANide</b></div>
        </div>
        <div class="ab-btns">
          <button id="abCopy" class="ab-btn">Copy debug info</button>
          <button id="abLogs" class="ab-btn">Open logs</button>
          <button id="abX" class="ab-btn pri">Close</button>
        </div>
      </div>
      <div class="ab-foot">not a nide · a native pane, not a heap prisoner</div>`;
    document.body.appendChild(root);
    $("#abDevin").textContent = App.devinVer || "devin —";
    const ua = navigator.userAgent.match(/Edg\/([\d.]+)/);
    $("#abWv").textContent = ua ? " " + ua[1] : "";
    $("#abX").onclick = () => About.close();
    $("#abLogs").onclick = () => { About.close(); Bridge.send({ kind: "openLogs" }); };
    $("#abCopy").onclick = () => {
      const info = `NOtANide · ${App.devinVer || "devin ?"} · WebView2 ${ua ? ua[1] : "?"}` +
        ` · zoom ${App._zoom || 1} · panes ${Object.keys(App.panes).length}` +
        ` · fx ${App.animFx !== false ? "on" : "off"} · ${location.href}`;
      navigator.clipboard.writeText(info).then(() => toast("Debug info copied"));
    };
    // clicking the logo fires a split burst on the mosaic
    $("#abLogo").addEventListener("pointerdown", e => { e.stopPropagation(); About._burst = 6; });
    root.addEventListener("pointerdown", e => { if (e.target === root || e.target.id === "abCv") About.close(); });
    root.addEventListener("pointermove", e => {
      About._mx = e.clientX * devicePixelRatio; About._my = e.clientY * devicePixelRatio;
    });
    About._esc = e => { if (e.key === "Escape") About.close(); };
    document.addEventListener("keydown", About._esc, true);
    About._typewriter();
    About._start();
  },

  close() {
    cancelAnimationFrame(About._raf);
    clearInterval(About._typer);
    document.removeEventListener("keydown", About._esc, true);
    if (About._rsz) removeEventListener("resize", About._rsz);
    $("#about")?.remove();
  },

  _typewriter() {
    const tgt = $("#abType"), ph = About.PHRASES;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { tgt.textContent = ph[0]; return; }
    let pi = 0, ci = 0, del = false, pause = 0;
    About._typer = setInterval(() => {
      if (pause > 0) { pause--; return; }
      const s = ph[pi];
      ci += del ? -1 : 1;
      tgt.textContent = s.slice(0, Math.max(0, ci));
      if (!del && ci >= s.length) { del = true; pause = 34; }
      else if (del && ci <= 0) { del = false; pi = (pi + 1) % ph.length; pause = 8; }
    }, 55);
  },

  // ---- split-tree mosaic ----
  _start() {
    const cv = $("#abCv"), ctx = cv.getContext("2d"), dpr = devicePixelRatio;
    const fit = () => { cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; };
    fit();
    About._rsz = fit; addEventListener("resize", fit);
    const now0 = performance.now();
    const mk = (x, y, w, h, fx) => ({
      x, y, w, h, kids: null, born: performance.now(), fx: fx || 0,
      hue: About.HUES[Math.floor(Math.random() * About.HUES.length)],
      type: ["code", "code", "chat", "term"][Math.floor(Math.random() * 4)],
      seeds: Array.from({ length: 7 }, () => 0.35 + Math.random() * 0.6),
    });
    const root = mk(0, 0, cv.width, cv.height);
    root.type = "code"; root.hue = About.HUES[0];
    About._root = root;
    About._step = 0; About._burst = 14; // dramatic opening cascade
    About._gx = cv.width / 2; About._gy = cv.height / 2;

    const parts = Array.from({ length: 46 }, () => ({
      x: Math.random() * cv.width, y: Math.random() * cv.height,
      v: (0.05 + Math.random() * 0.12) * dpr, r: (0.6 + Math.random() * 1.4) * dpr,
      a: 0.12 + Math.random() * 0.25,
    }));

    const leaves = n => n.kids ? [...leaves(n.kids[0]), ...leaves(n.kids[1])] : [n];
    const internals = n => !n.kids ? [] : [n, ...internals(n.kids[0]), ...internals(n.kids[1])];
    const rnd = (a, b) => a + Math.random() * (b - a);

    function split(n, now) {
      const vert = n.w > n.h ? Math.random() < 0.82 : Math.random() < 0.3;
      const r = rnd(0.3, 0.7);
      n.kids = vert
        ? [mk(n.x, n.y, n.w * r, n.h, now), mk(n.x + n.w * r, n.y, n.w * (1 - r), n.h, now)]
        : [mk(n.x, n.y, n.w, n.h * r, now), mk(n.x, n.y + n.h * r, n.w, n.h * (1 - r), now)];
      n.kids[0].fxEdge = vert ? "r" : "b";
      n.kids[1].fxEdge = vert ? "l" : "t";
    }

    function tick(now) {
      const L = leaves(About._root);
      if (About._burst > 0) { About._burst--; const big = L.filter(n => n.w > 140 * dpr && n.h > 100 * dpr); if (big.length) split(big[Math.floor(Math.random() * big.length)], now); return; }
      const wantSplit = L.length < 6 || (L.length < 34 && Math.random() < 0.6);
      if (wantSplit) {
        const big = L.filter(n => n.w > 140 * dpr && n.h > 100 * dpr);
        if (big.length) split(big[Math.floor(Math.random() * big.length)], now);
      } else {
        const cand = internals(About._root).filter(n => n.kids);
        if (cand.length > 1) {
          const n = cand[Math.floor(Math.random() * cand.length)];
          n.kids = null; n.born = now;
          n.hue = About.HUES[Math.floor(Math.random() * About.HUES.length)];
          n.seeds = Array.from({ length: 7 }, () => 0.35 + Math.random() * 0.6);
        }
      }
      About._step = now + rnd(500, 1100);
    }

    const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
    const rgba = (c, a) => { const [r, g, b] = hex(c); return `rgba(${r},${g},${b},${a})`; };
    const rr = (x, y, w, h, r) => { // rounded rect path
      ctx.beginPath();
      ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    };

    function drawLeaf(n, now) {
      const age = Math.min(1, (now - n.born) / 400), a = age * age;
      const ins = 1.2 * dpr;
      ctx.fillStyle = rgba(n.hue, 0.05 * a);
      ctx.strokeStyle = rgba(n.hue, 0.28 * a);
      ctx.lineWidth = dpr;
      ctx.fillRect(n.x + ins, n.y + ins, n.w - ins * 2, n.h - ins * 2);
      ctx.strokeRect(n.x + ins, n.y + ins, n.w - ins * 2, n.h - ins * 2);
      // split flash — bright accent on the newborn's outer edge, decays fast
      const fa = Math.max(0, 1 - (now - n.fx) / 700);
      if (n.fx && fa > 0) {
        ctx.save(); ctx.shadowColor = rgba(n.hue, 0.9); ctx.shadowBlur = 14 * dpr * fa;
        ctx.strokeStyle = rgba(n.hue, 0.85 * fa); ctx.lineWidth = 2.2 * dpr;
        ctx.strokeRect(n.x + ins, n.y + ins, n.w - ins * 2, n.h - ins * 2);
        ctx.restore();
      }
      const W = n.w / dpr, H = n.h / dpr;
      if (W < 120 || H < 90) return;
      const px = n.x, py = n.y;
      // title bar
      ctx.fillStyle = rgba(n.hue, 0.14 * a);
      ctx.fillRect(px + ins, py + ins, n.w - ins * 2, 15 * dpr);
      ctx.fillStyle = rgba(n.hue, 0.5 * a);
      for (let d = 0; d < 3; d++) {
        ctx.beginPath(); ctx.arc(px + (10 + d * 10) * dpr, py + 8.5 * dpr, 2.2 * dpr, 0, 7);
        ctx.fill();
      }
      const rows = Math.min(n.seeds.length, Math.floor((H - 40) / 18));
      if (n.type === "chat") {
        for (let i = 0; i < Math.min(4, Math.floor((H - 40) / 26)); i++) {
          const right = (n.seeds[i] > 0.62);
          const bw = n.w * (0.32 + n.seeds[(i + 3) % 7] * 0.3);
          const bx = right ? px + n.w - bw - 10 * dpr : px + 10 * dpr;
          const by = py + (28 + i * 26) * dpr;
          ctx.fillStyle = rgba(n.hue, (right ? 0.16 : 0.10) * a);
          rr(bx, by, bw, 16 * dpr, 5 * dpr); ctx.fill();
        }
      } else {
        // code / term — text bars, term gets a $ prompt and live cursor
        ctx.font = `${9 * dpr}px Consolas,monospace`;
        for (let i = 0; i < rows; i++) {
          const y = py + (30 + i * 18) * dpr;
          const off = n.seeds[i] * 24 * dpr;
          if (n.type === "term" && i === 0) {
            ctx.fillStyle = rgba(n.hue, 0.7 * a);
            ctx.fillText("$", px + 10 * dpr, y + 4 * dpr);
          }
          const segs = n.type === "code" ? 3 : 1;
          let sx = px + (n.type === "term" && i === 0 ? 22 : 10) * dpr + off;
          for (let sgi = 0; sgi < segs; sgi++) {
            const segW = n.w * 0.12 * n.seeds[(i + sgi) % 7] + 14 * dpr;
            ctx.fillStyle = rgba(n.hue, (0.22 - sgi * 0.06) * a);
            rr(sx, y, segW, 5.5 * dpr, 2.5 * dpr); ctx.fill();
            sx += segW + 8 * dpr;
          }
        }
        if (n.type === "term" && now - n.born < 6000 && Math.sin(now / 260) > 0) {
          ctx.fillStyle = rgba(n.hue, 0.85 * a);
          ctx.fillRect(px + 10 * dpr, py + (30 + rows * 18) * dpr, 7 * dpr, 9 * dpr);
        }
      }
    }

    function frame(now) {
      if (now >= About._step || About._burst > 0) tick(now);
      // glow eases toward the cursor (parallax), falls back to a slow drift
      const tx = About._mx > -1e3 ? About._mx : cv.width * (0.5 + 0.3 * Math.sin(now / 9000));
      const ty = About._my > -1e3 ? About._my : cv.height * (0.4 + 0.25 * Math.cos(now / 11000));
      About._gx += (tx - About._gx) * 0.05; About._gy += (ty - About._gy) * 0.05;
      ctx.clearRect(0, 0, cv.width, cv.height);
      const g = ctx.createRadialGradient(About._gx, About._gy, 0, About._gx, About._gy, cv.width * 0.5);
      g.addColorStop(0, "rgba(91,141,217,.11)"); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g; ctx.fillRect(0, 0, cv.width, cv.height);
      // drifting dust
      ctx.fillStyle = "rgba(180,200,240,.5)";
      for (const p of parts) {
        p.y -= p.v; if (p.y < -4) { p.y = cv.height + 4; p.x = Math.random() * cv.width; }
        ctx.globalAlpha = p.a * (0.6 + 0.4 * Math.sin(now / 700 + p.x));
        ctx.fillRect(p.x, p.y, p.r, p.r);
      }
      ctx.globalAlpha = 1;
      for (const n of leaves(About._root)) drawLeaf(n, now);
      About._raf = requestAnimationFrame(frame);
    }
    frame(now0);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) cancelAnimationFrame(About._raf);
  },
};
window.About = About;
