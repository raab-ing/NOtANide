// bridge.js — thin channel to the C# shell. chrome.webview.postMessage both
// ways. C# posts parsed objects; we get {kind, pane, ...} payloads.
"use strict";

const Bridge = (() => {
  const handlers = new Set();
  const pending = new Map();
  let reqId = 0;

  window.chrome.webview.addEventListener("message", e => {
    const m = e.data;
    // request/response correlation for rpc-ish kinds
    if (m && m.reqId && pending.has(m.reqId)) {
      const w = pending.get(m.reqId);
      pending.delete(m.reqId);
      w(m);
      return;
    }
    for (const h of handlers) {
      try { h(m); } catch (err) { console.error("bridge handler", err); }
    }
  });

  return {
    send(obj) { window.chrome.webview.postMessage(obj); },
    onMessage(h) { handlers.add(h); return () => handlers.delete(h); },
    // request → host replies echoing reqId
    request(kind, extra = {}, timeoutMs = 15000) {
      const rid = "r" + (++reqId);
      return new Promise((res, rej) => {
        const t = setTimeout(() => { pending.delete(rid); rej(new Error(kind + " timeout")); }, timeoutMs);
        pending.set(rid, m => { clearTimeout(t); res(m); });
        this.send({ kind, reqId: rid, ...extra });
      });
    },
  };
})();

// Small shared utilities.
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const el = (tag, cls, text) => {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
};
const esc = s => String(s ?? "").replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// surface JS errors to the host log while we shake out the build
window.addEventListener("error", e => {
  try { Bridge.send({ kind: "jlog", msg: `onerror ${e.message} @${e.filename}:${e.lineno}` }); } catch { }
});
window.addEventListener("unhandledrejection", e => {
  try { Bridge.send({ kind: "jlog", msg: `unhandledrejection ${e.reason}` }); } catch { }
});
function jlog(msg) { try { Bridge.send({ kind: "jlog", msg: String(msg) }); } catch { } }

function toast(msg, isErr = false) {
  let host = $("#toasts");
  if (!host) { host = el("div"); host.id = "toasts"; document.body.appendChild(host); }
  // dedupe: same message while its toast is alive → bump a ×N badge
  const last = host.lastElementChild;
  if (last && last._msg === msg) {
    last._n = (last._n || 1) + 1;
    last.querySelector(".t-n").textContent = "×" + last._n;
    clearTimeout(last._t); last._t = setTimeout(() => last.remove(), 5600);
    return;
  }
  const t = el("div", "toast" + (isErr ? " err" : ""));
  t._msg = msg;
  t.innerHTML = `<span class="t-ic">${isErr ? I("x") : I("check")}</span><span>${esc(msg)}</span><span class="t-n"></span>`;
  host.appendChild(t);
  t._t = setTimeout(() => t.remove(), 5600);
  // cap at 3 visible — drop the oldest
  while (host.children.length > 3) { clearTimeout(host.firstChild._t); host.firstChild.remove(); }
}

function ago(tsSec) {
  // sessions.db epochs are seconds
  const ms = tsSec > 1e12 ? tsSec : tsSec * 1000;
  const d = Date.now() - ms;
  if (d < 60e3) return "just now";
  if (d < 3600e3) return Math.round(d / 60e3) + " minutes ago";
  if (d < 86400e3) return Math.round(d / 3600e3) + " hours ago";
  if (d < 172800e3) return "yesterday";
  return Math.round(d / 86400e3) + " days ago";
}

function baseName(p) {
  if (!p) return "";
  p = p.replace(/[\\/]+$/, "");
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i >= 0 ? p.slice(i + 1) : p;
}
