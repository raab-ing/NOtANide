// md.js — compact markdown → HTML. Escapes everything first (no raw HTML
// passthrough), then rebuilds structure. Covers what agent output actually
// uses: fenced code, inline code, bold/italic/strike, links, images,
// headings, lists (ul/ol/task), blockquotes, tables, hr.
"use strict";

const Md = (() => {
  const escHtml = s => String(s ?? "").replace(/[&<>"]/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function inline(s) {
    // images ![alt](src)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g,
      (_, a, u) => `<img alt="${a}" src="${u}" loading="lazy">`);
    // links [t](u) — only http(s), mailto, file-ish kept text-only
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, t, u) => {
      const safe = /^(https?:|mailto:)/i.test(u) ? u : "";
      return safe ? `<a href="${safe}" target="_blank" rel="noopener">${t}</a>` : t;
    });
    // bare urls
    s = s.replace(/(^|[\s(>])((?:https?:\/\/)[^\s<)]+)/g,
      (_, pre, u) => `${pre}<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
    // inline code (already-escaped text, backticks intact)
    s = s.replace(/`([^`\n]+)`/g, (_, c) => `<code>${c}</code>`);
    // bold, italic, strike
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1<em>$2</em>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    return s;
  }

  function render(src) {
    const text = escHtml(src ?? "");
    const lines = text.split("\n");
    const out = [];
    let i = 0, para = [];

    const flushPara = () => {
      if (para.length) { out.push("<p>" + para.join("\n") + "</p>"); para = []; }
    };

    while (i < lines.length) {
      const line = lines[i];

      // fenced code
      const fence = /^```(\w*)\s*$/.exec(line.trim());
      if (fence) {
        flushPara();
        const lang = fence[1];
        const buf = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) buf.push(lines[i++]);
        i++; // closing fence
        out.push(`<pre><code class="lang-${lang}">${buf.join("\n")}</code></pre>`);
        continue;
      }

      // heading
      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      if (h) { flushPara(); const n = h[1].length; out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }

      // hr
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushPara(); out.push("<hr>"); i++; continue; }

      // blockquote
      if (/^\s*>\s?/.test(line)) {
        flushPara();
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
        out.push(`<blockquote>${render(buf.join("\n"))}</blockquote>`);
        continue;
      }

      // table (header | ... next line is ---|---)
      if (line.includes("|") && i + 1 < lines.length &&
          /^\s*\|?[\s:|-]+\|?[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
        flushPara();
        const rows = [];
        const cells = l => l.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map(c => inline(c.trim()));
        const header = cells(line);
        i += 2;
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push("<table><thead><tr>" + header.map(c => `<th>${c}</th>`).join("") +
          "</tr></thead><tbody>" +
          rows.map(r => "<tr>" + r.map(c => `<td>${c}</td>`).join("") + "</tr>").join("") +
          "</tbody></table>");
        continue;
      }

      // lists (ul/ol/task) — one nesting level is plenty for chat output
      const lm = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (lm) {
        flushPara();
        const ordered = /\d/.test(lm[2][0]);
        const tag = ordered ? "ol" : "ul";
        const items = [];
        while (i < lines.length) {
          const m2 = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (!m2) break;
          let body = m2[3];
          const task = /^\[( |x|X)\]\s+(.*)$/.exec(body);
          if (task) {
            const chk = I(task[1].toLowerCase() === "x" ? "boxCheck" : "box", "md-chk");
            body = `${chk} ${inline(task[2])}`;
          } else body = inline(body);
          items.push(`<li>${body}</li>`);
          i++;
        }
        out.push(`<${tag}>${items.join("")}</${tag}>`);
        continue;
      }

      // blank line ends paragraph
      if (!line.trim()) { flushPara(); i++; continue; }

      para.push(inline(line));
      i++;
    }
    flushPara();
    return out.join("\n");
  }

  return { render, inline };
})();
