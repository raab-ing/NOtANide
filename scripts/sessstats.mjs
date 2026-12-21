import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync } from 'node:fs';
const tmp = 'C:\Users\Raab\AppData\Local\Temp\sesscopy';
mkdirSync(tmp, { recursive: true });
const dst = tmp + '\sessions.db';
for (const suf of ['', '-wal', '-shm'])
  try { copyFileSync('C:\Users\Raab\AppData\Roaming\Devin\cli\sessions.db' + suf, dst + suf); } catch {}
const db = new DatabaseSync(dst, { readOnly: true });
const day = Math.floor(Date.now() / 1000) - 86400;
const rows = db.prepare(`SELECT s.title,
  (SELECT COUNT(*) FROM prompt_history p WHERE p.session_id=s.id AND p.is_shell=0) prompts,
  (SELECT COUNT(*) FROM message_nodes m WHERE m.session_id=s.id) msgs,
  (SELECT COUNT(*) FROM message_nodes m WHERE m.session_id=s.id AND m.created_at>$day) day_msgs,
  (SELECT COUNT(DISTINCT m.created_at/300) FROM message_nodes m WHERE m.session_id=s.id)*5/60.0 active_h,
  (SELECT COUNT(*) FROM tool_call_state t WHERE t.session_id=s.id) tools
  FROM sessions s GROUP BY s.id ORDER BY s.last_activity_at DESC LIMIT 12`).all({ $day: day });
for (const s of rows)
  console.log(`${String(s.title).slice(0,28).padEnd(28)} prompts=${String(s.prompts).padStart(3)} msgs=${String(s.msgs).padStart(5)} 24h=${String(s.day_msgs||0).padStart(4)} acth=${(s.active_h||0).toFixed(1)} tools=${s.tools}`);
const u = db.prepare('SELECT COUNT(*) n FROM message_nodes WHERE session_id=(SELECT id FROM sessions ORDER BY last_activity_at DESC LIMIT 1) AND chat_message LIKE ?').get('%"role":"user"%');
console.log('user-role msgs latest session:', u.n);
