// hints.js — one-shot coach marks. Each id shows once ever (localStorage);
// dismissed by click-outside, Esc, or the × button. Never blocks input.
"use strict";

const Hints = {
  _open: null,

  seen(id) { try { return !!localStorage.getItem("ds_hint_" + id); } catch { return true; } },
  markSeen(id) { try { localStorage.setItem("ds_hint_" + id, "1"); } catch { } },

  // show(id, anchorEl, {title, text, place:'up'|'down'}) — no-op if already seen
  show(id, anchor, o) {
    if (!anchor || this.seen(id)) return;
    this.dismiss();
    this.markSeen(id);
    const h = el("div", "hint " + (o.place === "up" ? "up" : "down"));
    h.innerHTML =
      `<button class="hx" title="Dismiss">${I('x')}</button>` +
      `<div class="ht">${esc(o.title)}</div>` +
      `<div class="hd">${o.text}</div>`;
    document.body.appendChild(h);
    const r = anchor.getBoundingClientRect();
    const z = App._zoom || 1;
    const hw = h.offsetWidth * z, hgt = h.offsetHeight * z;
    let x = Math.max(8, Math.min(r.left, window.innerWidth - hw - 12));
    let y = o.place === "up" ? r.top - hgt - 9 : r.bottom + 9;
    if (y < 40) y = r.bottom + 9;
    if (y + hgt > window.innerHeight - 8) y = Math.max(44, r.top - hgt - 9);
    h.style.left = x / z + "px";
    h.style.top = y / z + "px";
    h.querySelector(".hx").onclick = () => this.dismiss();
    this._open = h;
    this._esc = ev => {
      if (ev.key === "Escape" || (ev.type === "mousedown" && !h.contains(ev.target) && ev.target !== anchor))
        this.dismiss();
    };
    setTimeout(() => {
      document.addEventListener("mousedown", this._esc);
      document.addEventListener("keydown", this._esc);
    }, 0);
    // auto-dismiss after a while — hints are ambient, not modal
    clearTimeout(this._t);
    this._t = setTimeout(() => this.dismiss(), 14000);
  },

  dismiss() {
    clearTimeout(this._t);
    if (this._open) { this._open.remove(); this._open = null; }
    document.removeEventListener("mousedown", this._esc);
    document.removeEventListener("keydown", this._esc);
  },

  // tour(id, steps) — one-shot guided walkthrough. steps: [{sel,title,text}];
  // missing anchors are skipped live. Back/Next/Skip/Finish + Esc.
  tour(id, steps) {
    if (this._touring || this.seen(id)) return;
    this._touring = true;
    this.dismiss();
    let i = 0;
    const scrim = el("div", "tour-scrim");
    const spot = el("div", "tour-spot");
    const card = el("div", "tour-card");
    document.body.append(scrim, spot, card);
    const cleanup = () => {
      this._touring = false;
      scrim.remove(); spot.remove(); card.remove();
      document.removeEventListener("keydown", esc);
    };
    const esc = ev => { if (ev.key === "Escape") { this.markSeen(id); cleanup(); } };
    document.addEventListener("keydown", esc);
    scrim.onmousedown = () => { this.markSeen(id); cleanup(); };
    const render = () => {
      // skip steps whose anchor isn't on screen right now (missing or hidden)
      let target = null, r = null;
      while (i < steps.length &&
             !(target = document.querySelector(steps[i].sel)) ||
             (r = target.getBoundingClientRect(), r.width + r.height === 0)) i++;
      if (i >= steps.length) { this.markSeen(id); cleanup(); return; }
      const z = App._zoom || 1;
      const st = steps[i];
      spot.style.left = (r.left - 6) / z + "px";
      spot.style.top = (r.top - 6) / z + "px";
      spot.style.width = (r.width + 12) / z + "px";
      spot.style.height = (r.height + 12) / z + "px";
      card.innerHTML =
        `<h4>${st.title}</h4><p>${st.text}</p>` +
        `<div class="tour-nav"><span class="t-step">${i + 1} / ${steps.length}</span>` +
        `<button class="t-skip">Skip</button>` +
        (i ? `<button class="t-back">Back</button>` : "") +
        `<button class="t-next">${i === steps.length - 1 ? "Finish" : "Next"}</button></div>`;
      // card below the target, flip above when clipped
      const cw = card.offsetWidth * z, ch = card.offsetHeight * z;
      let x = Math.max(8, Math.min(r.left, window.innerWidth - cw - 12));
      let y = r.bottom + 14;
      const below = y + ch <= window.innerHeight - 8;
      if (!below) y = Math.max(44, r.top - ch - 14);
      card.classList.toggle("flip", !below);
      // arrow points at the anchor center, clamped inside the card
      card.style.setProperty("--ax",
        Math.max(12, Math.min(r.left + r.width / 2 - x - 5, cw - 26)) + "px");
      card.style.left = x / z + "px";
      card.style.top = y / z + "px";
      card.querySelector(".t-skip").onclick = () => { this.markSeen(id); cleanup(); };
      card.querySelector(".t-next").onclick = () => {
        if (i === steps.length - 1) { this.markSeen(id); cleanup(); } else { i++; render(); }
      };
      const back = card.querySelector(".t-back");
      if (back) back.onclick = () => { i--; render(); };
    };
    render();
  },
};
