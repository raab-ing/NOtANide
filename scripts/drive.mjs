// CDP driver for the WebView2 inside NOtANide.exe
// usage:
//   node scripts/drive.mjs --eval "1+1"            → print expression result
//   node scripts/drive.mjs --eval-file file.js     → run a JS file in the page
//   node scripts/drive.mjs --shot out.png          → screenshot the webview
//   node scripts/drive.mjs --click x,y             → mouse click at coords
//   node scripts/drive.mjs --type "text"           → type text
// Requires NOtANide launched with:
//   set NOTANIDE_WEBVIEW_ARGS=--remote-debugging-port=9333
const PORT = process.env.DS_CDP_PORT || 9333;

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = list.find(t => t.type === "page" && t.url.includes("index.html"))
  || list.find(t => t.type === "page");
if (!page) { console.error("no page target", JSON.stringify(list.map(t => t.type + ":" + t.url))); process.exit(2); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pend = new Map();
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
};
const cmd = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id;
  pend.set(i, m => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
  ws.send(JSON.stringify({ id: i, method, params }));
});

const args = process.argv.slice(2);
async function main() {
  await cmd("Runtime.enable");
  if (args[0] === "--eval" || args[0] === "--eval-file") {
    const expr = args[0] === "--eval" ? args[1]
      : await (await import("node:fs/promises")).readFile(args[1], "utf8");
    const r = await cmd("Runtime.evaluate", {
      expression: expr, awaitPromise: true, returnByValue: true,
    });
    if (r.exceptionDetails)
      console.error("EXC", JSON.stringify(r.exceptionDetails).slice(0, 2000));
    else
      console.log(JSON.stringify(r.result?.value ?? r.result, null, 1)?.slice(0, 8000));
  } else if (args[0] === "--shot") {
    const r = await cmd("Page.captureScreenshot", { format: "png" });
    await (await import("node:fs/promises")).writeFile(args[1], Buffer.from(r.data, "base64"));
    console.log("shot →", args[1]);
  } else if (args[0] === "--click") {
    const [x, y] = args[1].split(",").map(Number);
    await cmd("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cmd("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    console.log("clicked", x, y);
  } else if (args[0] === "--type") {
    await cmd("Input.insertText", { text: args[1] });
    console.log("typed", args[1].length, "chars");
  } else if (args[0] === "--drag") {
    // --drag x1,y1,x2,y2[,steps][,dwellMs] — a real trusted drag for HTML5 DnD
    const [x1, y1, x2, y2, steps = 8, dwell = 0] = args[1].split(",").map(Number);
    await cmd("Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      const x = Math.round(x1 + (x2 - x1) * i / steps);
      const y = Math.round(y1 + (y2 - y1) * i / steps);
      await cmd("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left" });
      if (dwell && i === steps) await new Promise(r => setTimeout(r, dwell));
    }
    await cmd("Input.dispatchMouseEvent", { type: "mouseReleased", x: x2, y: y2, button: "left", clickCount: 1 });
    console.log("dragged", `${x1},${y1} -> ${x2},${y2}`);
  }
  ws.close();
}
await main();
process.exit(0);
