// elicit.js — `elicitation/create` typed-form cards (Devin's plan card uses
// this channel). Params: {message, mode:"form"|"url", requestedSchema,
// elicitationId?, url?, _meta:{cognition.ai/{title,submitLabel,summary,
// fields,values,formId,toolCallId}}}. Respond {action:"accept",content} |
// {action:"decline"} | {action:"cancel"}.
"use strict";

const Elicit = {
  // Build the card DOM; Session.onElicitation owns mount + lifecycle.
  card(sess, m, reply) {
    const p = m.params || {};
    const meta = p._meta || {};
    const M = k => meta["cognition.ai/" + k];
    const title = M("title") || "Agent request";
    const submitLabel = M("submitLabel") || "Submit";
    const formId = M("formId") || p.elicitationId || "";
    const card = el("div", "perm elc" + (isPlanForm(p) ? " plan" : ""));
    card.dataset.formId = formId;
    card.dataset.reqId = m.id;

    card.innerHTML = `<div class="pt">${I('plan')} ${esc(title)}</div>`;
    if (p.message) {
      const msg = el("div", "pd plan-md");
      msg.innerHTML = Md.render(String(p.message).slice(0, 16000));
      card.appendChild(msg);
    }
    const sum = M("summary");
    if (sum) {
      const s = el("div", "elc-sum");
      s.textContent = String(sum).slice(0, 4000);
      card.appendChild(s);
    }

    // ---- fields from requestedSchema (+ _meta values/field hints) ----
    const fields = el("div", "elc-fields");
    const inputs = new Map();
    const preset = M("values") || {};
    const props = p.requestedSchema?.properties || {};
    const order = fieldOrder(props, M("fields"));
    for (const name of order) {
      const spec = props[name] || {};
      const w = el("label", "elc-f" + (spec.type === "boolean" ? " bool" : ""));
      const lab = el("span", "elc-fl");
      lab.textContent = spec.title || spec.description || name;
      if ((p.requestedSchema?.required || []).includes(name)) lab.innerHTML += ' <i>*</i>';
      w.appendChild(lab);
      const inp = fieldInput(spec, preset[name] ?? spec.default);
      if (spec.description && spec.title) inp.title = spec.description;
      w.appendChild(inp.el);
      inputs.set(name, inp);
      fields.appendChild(w);
    }
    if (order.length) card.appendChild(fields);

    // ---- actions ----
    const btns = el("div", "pbtns");
    const done = (action, content) => {
      card.remove();
      sess.pendingElicits?.delete(m.id);
      if (!sess.pendingElicits?.size && !sess.pendingPerms?.size)
        sess.view.root.classList.remove("hasperm");
      reply(action === "accept" ? { action, content: content || {} } : { action });
    };
    if (p.mode === "url") {
      const open = el("button", "opt btn btn-pri");
      open.innerHTML = `<span>Open link</span>`;
      open.onclick = () => {
        Bridge.send({ kind: "browser.open", url: p.url || "" });
        done("accept");
      };
      btns.appendChild(open);
    } else {
      const ok = el("button", "opt btn btn-pri");
      ok.innerHTML = `<span>${esc(submitLabel)}</span><kbd class="kh">1</kbd>`;
      ok.onclick = () => {
        const vals = {};
        for (const [name, inp] of inputs) vals[name] = inp.get();
        done("accept", vals);
      };
      btns.appendChild(ok);
      const no = el("button", "opt btn btn-sec");
      no.innerHTML = `<span>Decline</span><kbd class="kh">2</kbd>`;
      no.onclick = () => done("decline");
      btns.appendChild(no);
    }
    const cx = el("button", "opt btn btn-sec");
    cx.innerHTML = `<span>Cancel</span><kbd class="kh">${btns.children.length + 1}</kbd>`;
    cx.onclick = () => done("cancel");
    btns.appendChild(cx);
    card.appendChild(btns);

    // numeric hotkeys — same convention as permission cards
    const kd = ev => {
      if (!card.isConnected) { document.removeEventListener("keydown", kd); return; }
      const t = (ev.target.tagName || "").toLowerCase();
      if (t === "input" || t === "textarea" || t === "select" || ev.target.isContentEditable) return;
      const n = +ev.key;
      if (n >= 1 && n <= btns.children.length) { ev.preventDefault(); btns.children[n - 1].click(); }
    };
    document.addEventListener("keydown", kd);
    return card;
  },

  // elicitation/complete — drop the matching card if still mounted
  complete(sess, params) {
    const fid = params?.formId || params?.elicitationId ||
      params?._meta?.["cognition.ai/formId"] || "";
    for (const [id, card] of [...(sess.pendingElicits || new Map())]) {
      if (!fid || card.dataset.formId === fid) {
        card.remove();
        sess.pendingElicits.delete(id);
      }
    }
  },
};

function isPlanForm(p) {
  const m = p._meta || {};
  const t = (m["cognition.ai/title"] || "") + " " + (m["cognition.ai/formId"] || "") +
    " " + (p.message || "").slice(0, 200);
  return /plan/i.test(t);
}

// schema.properties is an unordered map in theory; prefer _meta.fields order
// when the agent sends one (array of names or {name,...} specs).
function fieldOrder(props, metaFields) {
  const names = Object.keys(props);
  if (!Array.isArray(metaFields)) return names;
  const seen = new Set();
  const out = [];
  for (const f of metaFields) {
    const n = typeof f === "string" ? f : f?.name;
    if (n && names.includes(n) && !seen.has(n)) { seen.add(n); out.push(n); }
  }
  for (const n of names) if (!seen.has(n)) out.push(n);
  return out;
}

function fieldInput(spec, value) {
  const opts = spec.enum || (Array.isArray(spec.oneOf) && spec.oneOf.every(o => o?.const != null)
    ? spec.oneOf.map(o => o.const) : null);
  if (opts) {
    const s = el("select", "inp elc-in");
    for (const v of opts) {
      const o = el("option"); o.value = String(v);
      o.textContent = String(spec.enumNames?.[opts.indexOf(v)] ?? v);
      s.appendChild(o);
    }
    if (value != null) s.value = String(value);
    return { el: s, get: () => s.value };
  }
  if (spec.type === "boolean") {
    const c = el("input", "elc-chk");
    c.type = "checkbox"; c.checked = value === true;
    return { el: c, get: () => c.checked };
  }
  if (spec.type === "number" || spec.type === "integer") {
    const i = el("input", "inp elc-in"); i.type = "number";
    if (value != null) i.value = value;
    const to = spec.type === "integer" ? v => parseInt(v, 10) : v => parseFloat(v);
    return { el: i, get: () => i.value === "" ? undefined : to(i.value) };
  }
  // string — textarea for multiline-ish hints or long values, else input
  const long = spec.format === "textarea" || spec.maxLength > 200 ||
    (typeof value === "string" && value.includes("\n"));
  const i = el(long ? "textarea" : "input", "inp elc-in" + (long ? " ta" : ""));
  if (!long) i.type = "text"; else i.rows = 3;
  if (value != null) i.value = value;
  return { el: i, get: () => i.value };
}
