// lockholder.mjs — spawn devin.exe acp, authenticate, session/load a sid,
// then just hold the lock. Usage: node scripts/lockholder.mjs <sessionId> [cwd]
import { spawn } from "node:child_process";
import fs from "node:fs";

const sid = process.argv[2] || "ambiguous-twist";
const cwd = process.argv[3] || "F:/.dev/LocalWork";
const toml = fs.readFileSync(process.env.APPDATA + "/devin/credentials.toml", "utf8");
const key = (toml.match(/(?:windsurf_api_key|api_key)\s*=\s*"([^"]+)"/) || [])[1] || "";
const exe = process.env.LOCALAPPDATA +
  "/Programs/Devin/resources/app/extensions/windsurf/devin/bin/devin.exe";

const p = spawn(exe, ["acp"], { stdio: ["pipe", "pipe", "pipe"] });
const send = o => p.stdin.write(JSON.stringify(o) + "\n");
let buf = "";
p.stdout.on("data", d => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    try {
      const m = JSON.parse(line);
      if (m.id === 2 && !m.error) authed = true;
      if (m.id) console.log("RES", m.id, JSON.stringify(m.result || m.error).slice(0, 220));
      else if (m.method === "session/request_permission")
        send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    } catch { }
  }
});
p.stderr.on("data", d => process.stderr.write("[err] " + d.toString().slice(0, 200)));
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "lock-holder", version: "0" } } });
let authed = false;
setTimeout(() => send({ jsonrpc: "2.0", id: 2, method: "authenticate", params: { methodId: "devin-browser", meta: { api_key: key } } }), 800);
setTimeout(function load() {
  if (!authed) return setTimeout(load, 500);
  send({ jsonrpc: "2.0", id: 3, method: "session/load", params: { sessionId: sid, cwd, mcpServers: [] } });
}, 1500);
setTimeout(() => console.log("HOLDER_ALIVE pid", p.pid), 3500);
setInterval(() => { }, 60000);
