using System.IO;
using System.Linq;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace NOtANide;

// Read-only access to Devin's own session store for the sidebar and the
// locked-session transcript fallback. Never writes; opens with pooling off
// so we never hold a handle the CLI cares about.
public static class SessionsDb
{
    private static string Cs => $"Data Source={Paths.SessionsDb};Mode=ReadOnly;Pooling=false";

    public static bool Available => File.Exists(Paths.SessionsDb);

    public sealed record SessionRow(
        string Id, string Title, string Dir, string? Model, string? Mode,
        long CreatedAt, long LastActivity, bool Hidden, string? WDirs);

    public static string? LastError;

    public static List<SessionRow> ListSessions()
    {
        var rows = new List<SessionRow>();
        try
        {
            using var db = OpenReadDb();
            using var cmd = db.CreateCommand();
            cmd.CommandText = """
                SELECT id, title, working_directory, model, agent_mode,
                       created_at, last_activity_at, hidden, workspace_dirs
                FROM sessions ORDER BY last_activity_at DESC
                """;
            cmd.CommandTimeout = 5;
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                rows.Add(new SessionRow(
                    r.IsDBNull(0) ? "" : r.GetString(0),
                    r.IsDBNull(1) ? "" : r.GetString(1),
                    r.IsDBNull(2) ? "" : r.GetString(2),
                    r.IsDBNull(3) ? null : r.GetString(3),
                    r.IsDBNull(4) ? null : r.GetString(4),
                    r.IsDBNull(5) ? 0 : r.GetInt64(5),
                    r.IsDBNull(6) ? 0 : r.GetInt64(6),
                    !r.IsDBNull(7) && r.GetInt64(7) != 0,
                    r.IsDBNull(8) ? null : r.GetString(8)));
            }
            LastError = null;
        }
        catch (Exception e) { LastError = e.Message; }
        return rows;
    }

    public sealed record MsgRow(long RowId, long NodeId, long ParentId, string ChatMessage, long CreatedAt);

    // Latest transcript rows for the read-only fallback (locked sessions) and
    // timestamp-filtered history on attach. `since` is epoch seconds; 0 = all.
    // DESC+LIMIT then reverse: when the window exceeds the cap we keep the
    // NEWEST rows (ASC+LIMIT would show ancient history and drop the tail).
    public static List<MsgRow> TailMessages(string sessionId, long afterRowId = 0,
        long sinceEpochSec = 0, int limit = 1500, long beforeRowId = 0)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var rows = new List<MsgRow>();
            try
            {
                using var db = OpenReadDb();
                using var cmd = db.CreateCommand();
                cmd.CommandText = """
                    SELECT row_id, node_id, parent_node_id, chat_message, created_at
                    FROM message_nodes
                    WHERE session_id = $sid AND row_id > $after AND created_at >= $since
                      AND ($before <= 0 OR row_id < $before)
                    ORDER BY row_id DESC LIMIT $lim
                    """;
                cmd.Parameters.AddWithValue("$sid", sessionId);
                cmd.Parameters.AddWithValue("$after", afterRowId);
                cmd.Parameters.AddWithValue("$since", sinceEpochSec);
                cmd.Parameters.AddWithValue("$lim", limit);
                cmd.Parameters.AddWithValue("$before", beforeRowId);
                cmd.CommandTimeout = 5;
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    rows.Add(new MsgRow(
                        r.IsDBNull(0) ? 0 : r.GetInt64(0),
                        r.IsDBNull(1) ? 0 : r.GetInt64(1),
                        r.IsDBNull(2) ? 0 : r.GetInt64(2),
                        r.IsDBNull(3) ? "" : r.GetString(3),
                        r.IsDBNull(4) ? 0 : r.GetInt64(4)));
                }
                LastError = null;
                rows.Reverse();
                return rows;
            }
            catch (Exception e)
            {
                LastError = e.Message;
                var busy = e.Message.Contains("locked", StringComparison.OrdinalIgnoreCase)
                        || e.Message.Contains("busy", StringComparison.OrdinalIgnoreCase);
                if (!busy || attempt == 1) { rows.Reverse(); return rows; }
                Thread.Sleep(150);
            }
        }
        return new List<MsgRow>();
    }

    // Open sessions.db read-only; if that fails (e.g. -shm missing while -wal
    // exists), copy db+wal+shm to a temp dir and open the copy. Never VSS:
    // a snapshot would only give us the same bytes with admin requirements.
    private static SqliteConnection OpenReadDb()
    {
        try
        {
            var db = new SqliteConnection(Cs);
            db.Open();
            return db;
        }
        catch
        {
            var dir = Path.Combine(Path.GetTempPath(), "devinsucks-dbcopy");
            Directory.CreateDirectory(dir);
            var dst = Path.Combine(dir, "sessions.db");
            foreach (var suf in new[] { "", "-wal", "-shm" })
                try { File.Copy(Paths.SessionsDb + suf, dst + suf, true); } catch { }
            var db = new SqliteConnection($"Data Source={dst};Mode=ReadOnly;Pooling=false");
            db.Open();
            return db;
        }
    }

    // Archive/unarchive via Devin's own `hidden` flag — shared state, so the
    // session disappears from the real IDE too (that is the point).
    public static string? SetHidden(string sessionId, bool hidden)
    {
        try
        {
            using var db = new SqliteConnection(
                $"Data Source={Paths.SessionsDb};Mode=ReadWrite;Pooling=false");
            db.Open();
            using var c0 = db.CreateCommand();
            c0.CommandText = "PRAGMA busy_timeout=5000";
            c0.ExecuteNonQuery();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "UPDATE sessions SET hidden = $h WHERE id = $s";
            cmd.Parameters.AddWithValue("$h", hidden ? 1 : 0);
            cmd.Parameters.AddWithValue("$s", sessionId);
            cmd.ExecuteNonQuery();
            return null;
        }
        catch (Exception e) { return e.Message; }
    }

    // Rename fallback for sessions we don't have attached — the wire call
    // (_cognition.ai/session/rename) only works on sessions loaded in our
    // acp process, so the sidebar path writes the column directly.
    public static string? Rename(string sessionId, string title)
    {
        try
        {
            using var db = new SqliteConnection(
                $"Data Source={Paths.SessionsDb};Mode=ReadWrite;Pooling=false");
            db.Open();
            using var c0 = db.CreateCommand();
            c0.CommandText = "PRAGMA busy_timeout=5000";
            c0.ExecuteNonQuery();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "UPDATE sessions SET title = $t WHERE id = $s";
            cmd.Parameters.AddWithValue("$t", (object?)title ?? "");
            cmd.Parameters.AddWithValue("$s", sessionId);
            cmd.ExecuteNonQuery();
            return null;
        }
        catch (Exception e) { return e.Message; }
    }

    public sealed record SubHead(string AgentId, long NodeId, long UpdatedAt);

    // Per-session rollup for the home cards: submitted prompts, transcript
    // messages (total + last 24h), tool calls, total model tokens
    // (context_input + output + cache_creation from assistant metrics), total
    // model time (sum of total_time_ms), and billed cost from sessions.metadata.
    // Assistant rows are written ~15x per message_id as streaming snapshots —
    // group by message_id and take MAX per metric (later copies are complete).
    public sealed record SessStat(string Id, long Prompts, long Msgs,
        long DayMsgs, long Tools, double Tokens, long ModelMs,
        double Acu, double Credit,
        double TokIn, double TokOut, double TokCache);

    // Metrics scans are the expensive part — cache per session, invalidated by
    // last_activity_at, so unchanged sessions never rescan their transcript.
    private static readonly Dictionary<string, (long Activity, SessStat Stat)> _statCache = new();

    public static List<SessStat> CardStats()
    {
        var rows = new List<SessStat>();
        var day = DateTimeOffset.UtcNow.ToUnixTimeSeconds() - 86400;
        try
        {
            using var db = OpenReadDb();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT id, last_activity_at, metadata FROM sessions";
            cmd.CommandTimeout = 10;
            var sess = new List<(string Id, long Activity, string Meta)>();
            using (var r = cmd.ExecuteReader())
                while (r.Read())
                    sess.Add((r.GetString(0), r.IsDBNull(1) ? 0 : r.GetInt64(1),
                        r.IsDBNull(2) ? "" : r.GetString(2)));

            var alive = new HashSet<string>();
            using var detail = db.CreateCommand();
            detail.CommandTimeout = 20;
            var pSid = detail.CreateParameter(); pSid.ParameterName = "$sid";
            var pDay = detail.CreateParameter(); pDay.ParameterName = "$day";
            detail.Parameters.Add(pSid); detail.Parameters.Add(pDay);
            pDay.Value = day;
            detail.CommandText = """
                SELECT
                  (SELECT COUNT(*) FROM prompt_history p
                    WHERE p.session_id = $sid AND p.is_shell = 0),
                  (SELECT COUNT(*) FROM message_nodes m
                    WHERE m.session_id = $sid),
                  (SELECT COUNT(*) FROM message_nodes m
                    WHERE m.session_id = $sid AND m.created_at > $day),
                  (SELECT COUNT(*) FROM tool_call_state t
                    WHERE t.session_id = $sid),
                  COALESCE(r.toks, 0), COALESCE(r.ms, 0),
                  COALESCE(r.tin, 0), COALESCE(r.tout, 0), COALESCE(r.tca, 0)
                FROM (
                  SELECT SUM(tok) toks, SUM(ms) ms,
                         SUM(tin) tin, SUM(tout) tout, SUM(tca) tca FROM (
                    SELECT MAX(COALESCE(json_extract(m.chat_message,'$.metadata.metrics.context_input_tokens'),0)
                         + COALESCE(json_extract(m.chat_message,'$.metadata.metrics.output_tokens'),0)
                         + COALESCE(json_extract(m.chat_message,'$.metadata.metrics.cache_creation_tokens'),0)) tok,
                           MAX(COALESCE(json_extract(m.chat_message,'$.metadata.metrics.input_tokens'),
                                        json_extract(m.chat_message,'$.metadata.metrics.context_input_tokens'),0)) tin,
                           MAX(COALESCE(json_extract(m.chat_message,'$.metadata.metrics.output_tokens'),0)) tout,
                           MAX(COALESCE(json_extract(m.chat_message,'$.metadata.metrics.cache_read_tokens'),0)
                         + COALESCE(json_extract(m.chat_message,'$.metadata.metrics.cache_creation_tokens'),0)) tca,
                           MAX(COALESCE(json_extract(m.chat_message,'$.metadata.metrics.total_time_ms'),0)) ms
                    FROM message_nodes m
                    WHERE m.session_id = $sid AND m.chat_message LIKE '%output_tokens%'
                    GROUP BY json_extract(m.chat_message,'$.message_id')
                  )
                ) r
                """;
            foreach (var (id, activity, meta) in sess)
            {
                alive.Add(id);
                var (acu, credit) = MetaCosts(meta);
                if (_statCache.TryGetValue(id, out var c) && c.Activity == activity)
                {
                    rows.Add(c.Stat);
                    continue;
                }
                pSid.Value = id;
                using var r = detail.ExecuteReader();
                if (r.Read())
                {
                    var st = new SessStat(id, r.GetInt64(0), r.GetInt64(1),
                        r.GetInt64(2), r.GetInt64(3), r.GetDouble(4),
                        Convert.ToInt64(r.GetValue(5)), acu, credit,
                        r.GetDouble(6), r.GetDouble(7), r.GetDouble(8));
                    _statCache[id] = (activity, st);
                    rows.Add(st);
                }
            }
            foreach (var k in _statCache.Keys.Where(k => !alive.Contains(k)).ToList())
                _statCache.Remove(k);
        }
        catch (Exception e) { LastError = e.Message; }
        return rows;
    }

    private static (double Acu, double Credit) MetaCosts(string meta)
    {
        if (string.IsNullOrEmpty(meta)) return (0, 0);
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(meta);
            var root = doc.RootElement;
            double acu = root.TryGetProperty("total_acu_cost", out var a) && a.ValueKind == System.Text.Json.JsonValueKind.Number ? a.GetDouble() : 0;
            double cr = root.TryGetProperty("total_credit_cost", out var c) && c.ValueKind == System.Text.Json.JsonValueKind.Number ? c.GetDouble() : 0;
            return (acu, cr);
        }
        catch { return (0, 0); }
    }

    public static List<SubHead> Subagents(string sessionId)
    {
        var rows = new List<SubHead>();
        try
        {
            using var db = OpenReadDb();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT agent_id, chain_node_id, updated_at " +
                "FROM subagent_heads WHERE session_id = $sid ORDER BY updated_at DESC";
            cmd.Parameters.AddWithValue("$sid", sessionId);
            cmd.CommandTimeout = 5;
            using var r = cmd.ExecuteReader();
            while (r.Read())
                rows.Add(new SubHead(r.GetString(0), r.GetInt64(1), r.GetInt64(2)));
        }
        catch { }
        return rows;
    }

    // Prompt history for composer ↑/↓ recall (Devin's own prompt_history).
    public static List<string> Prompts(string sessionId, int limit = 200)
    {
        var rows = new List<string>();
        try
        {
            using var db = OpenReadDb();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT content FROM prompt_history " +
                "WHERE session_id = $sid AND is_shell = 0 ORDER BY id DESC LIMIT $lim";
            cmd.Parameters.AddWithValue("$sid", sessionId);
            cmd.Parameters.AddWithValue("$lim", limit);
            cmd.CommandTimeout = 5;
            using var r = cmd.ExecuteReader();
            while (r.Read()) rows.Add(r.GetString(0));
        }
        catch { }
        return rows;
    }

    public sealed record PromptRow(string Content, string Sid, string Title);

    // Cross-session prompt corpus — the Library "suggest a skill" miner
    // clusters these to find recurring workflows. prompt_history is sparse
    // (composer recall only); the real corpus is user-role message_nodes.
    // Newest-first; the LIKE pre-filter is a cheap byte-scan vs json_extract.
    public static List<PromptRow> AllPrompts(int limit = 1000)
    {
        var rows = new List<PromptRow>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using var db = OpenReadDb();
            // user prompts stored as message nodes — DESC+LIMIT stops the
            // LIKE scan once enough newest matches are collected
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT m.chat_message, m.session_id, COALESCE(s.title,'') " +
                    "FROM message_nodes m LEFT JOIN sessions s ON s.id = m.session_id " +
                    "WHERE m.chat_message LIKE '%\"role\":\"user\"%' " +
                    "OR m.chat_message LIKE '%\"role\": \"user\"%' " +
                    "ORDER BY m.row_id DESC LIMIT $lim";
                cmd.Parameters.AddWithValue("$lim", limit * 3);   // tool-result/system rows sneak past LIKE
                cmd.CommandTimeout = 60;
                using var r = cmd.ExecuteReader();
                while (r.Read() && rows.Count < limit)
                {
                    var content = ExtractUserText(r.GetString(0));
                    if (content.Length < 8 || !seen.Add(content)) continue;
                    rows.Add(new PromptRow(content, r.GetString(1), r.GetString(2)));
                }
            }
            // composer history is a distinct source — merge anything it adds
            using (var cmd2 = db.CreateCommand())
            {
                cmd2.CommandText = "SELECT ph.content, ph.session_id, COALESCE(s.title,'') " +
                    "FROM prompt_history ph LEFT JOIN sessions s ON s.id = ph.session_id " +
                    "WHERE ph.is_shell = 0 ORDER BY ph.id DESC LIMIT $lim";
                cmd2.Parameters.AddWithValue("$lim", limit);
                cmd2.CommandTimeout = 5;
                using var r2 = cmd2.ExecuteReader();
                while (r2.Read() && rows.Count < limit * 2)
                {
                    var c = r2.GetString(0).Trim();
                    if (c.Length < 8 || !seen.Add(c)) continue;
                    rows.Add(new PromptRow(c, r2.GetString(1), r2.GetString(2)));
                }
            }
        }
        catch { }
        return rows;
    }

    // message_nodes.chat_message is OpenAI-shaped: content is a plain string
    // or an array of typed parts — pull the text either way.
    private static string ExtractUserText(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var rootEl = doc.RootElement;
            if (rootEl.TryGetProperty("role", out var roleEl) &&
                roleEl.GetString() != "user") return "";
            var c = rootEl.GetProperty("content");
            if (c.ValueKind == JsonValueKind.String) return c.GetString()?.Trim() ?? "";
            if (c.ValueKind == JsonValueKind.Array)
            {
                var sb = new System.Text.StringBuilder();
                foreach (var part in c.EnumerateArray())
                    if (part.TryGetProperty("text", out var t))
                    { if (sb.Length > 0) sb.Append(' '); sb.Append(t.GetString()); }
                return sb.ToString().Trim();
            }
        }
        catch { }
        return "";
    }

    // ---------- database tools (stats + prune) ----------

    public sealed record TableCount(string Name, long Rows);
    public sealed record SessUsage(string Id, string Title, long LastActivity,
        long Msgs, long Bytes, bool Protected, bool Locked);
    public sealed record DbStats(long Bytes, long WalBytes, long MsgRows,
        long PayloadBytes, long Oldest, long Newest, List<TableCount> Tables,
        List<SessUsage> Sessions, string? Err);

    // sids currently open in our panes come from the JS side; live-locked
    // sids are derived here. Both are protected from every prune mode.
    private static HashSet<string> ProtectedSids(IEnumerable<string> openSids)
    {
        var set = new HashSet<string>(openSids);
        foreach (var kv in LockPids())
            if (kv.Value == -1 || PidAlive(kv.Value)) set.Add(kv.Key);
        return set;
    }

    private static bool PidAlive(int pid)
    {
        if (pid <= 0) return false;
        try { using var p = System.Diagnostics.Process.GetProcessById(pid); return !p.HasExited; }
        catch { return false; }
    }

    private static string InList(IEnumerable<string> ids)
    {
        var sb = new System.Text.StringBuilder("(");
        var first = true;
        foreach (var id in ids)
        {
            if (!first) sb.Append(',');
            sb.Append('\'').Append(id.Replace("'", "''")).Append('\'');
            first = false;
        }
        if (first) sb.Append("NULL");
        return sb.Append(')').ToString();
    }

    public static DbStats Stats(IEnumerable<string> openSids)
    {
        var prot = ProtectedSids(openSids);
        var locks = LockPids();
        var tables = new List<TableCount>();
        var sessions = new List<SessUsage>();
        long bytes = 0, walBytes = 0, msgRows = 0, payload = 0, lo = 0, hi = 0;
        string? err = null;
        try { bytes = new FileInfo(Paths.SessionsDb).Length; } catch { }
        try { walBytes = new FileInfo(Paths.SessionsDb + "-wal").Length; } catch { }
        try
        {
            using var db = OpenReadDb();
            using var cmd = db.CreateCommand();
            cmd.CommandTimeout = 15;
            cmd.CommandText = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name";
            var names = new List<string>();
            using (var r = cmd.ExecuteReader())
                while (r.Read()) names.Add(r.GetString(0));
            foreach (var n in names)
            {
                try
                {
                    cmd.Parameters.Clear();
                    cmd.CommandText = $"SELECT COUNT(*) FROM \"{n.Replace("\"", "\"\"")}\"";
                    tables.Add(new TableCount(n, (long)(cmd.ExecuteScalar() ?? 0L)));
                }
                catch { tables.Add(new TableCount(n, -1)); }
            }
            cmd.CommandText = "SELECT COUNT(*), COALESCE(SUM(LENGTH(chat_message)),0), " +
                "COALESCE(MIN(created_at),0), COALESCE(MAX(created_at),0) FROM message_nodes";
            using (var r = cmd.ExecuteReader())
                if (r.Read())
                {
                    msgRows = r.GetInt64(0); payload = r.GetInt64(1);
                    lo = r.GetInt64(2); hi = r.GetInt64(3);
                }
            cmd.CommandText = """
                SELECT s.id, COALESCE(s.title,'') AS title, s.last_activity_at,
                       COUNT(m.row_id) AS msgs, COALESCE(SUM(LENGTH(m.chat_message)),0) AS bytes
                FROM sessions s LEFT JOIN message_nodes m ON m.session_id = s.id
                GROUP BY s.id ORDER BY bytes DESC
                """;
            using (var r = cmd.ExecuteReader())
                while (r.Read())
                {
                    var id = r.GetString(0);
                    sessions.Add(new SessUsage(id, r.GetString(1), r.GetInt64(2),
                        r.GetInt64(3), r.GetInt64(4), prot.Contains(id),
                        locks.ContainsKey(id) && (locks[id] == -1 || PidAlive(locks[id]))));
                }
        }
        catch (Exception e) { err = e.Message; }
        return new DbStats(bytes, walBytes, msgRows, payload, lo, hi, tables, sessions, err);
    }

    public sealed record PruneResult(bool Ok, string? Err, string Mode, bool Dry,
        long SizeBefore, long SizeAfter, long WalAfter, long MsgDeleted,
        long PayloadFreed, Dictionary<string, long> ChildDeleted,
        string? Backup, bool Vacuumed, string? VacuumErr, int ProtectedCount,
        int SessionsTouched);

    // mode "dead": drop all transcript rows + session-keyed children of
    //   inactive sessions (not open here, not live-locked). sessions rows —
    //   and so usage stats in their metadata — are never deleted.
    // mode "age": delete message_nodes older than beforeTs (epoch sec) in
    //   unprotected sessions.
    // mode "keep": per unprotected session keep only the newest keepLast msgs.
    public static PruneResult Prune(string mode, long beforeTs, long keepLast,
        IEnumerable<string> openSids, bool backup, bool vacuum, bool dry)
    {
        var prot = ProtectedSids(openSids);
        var r = new PruneResult(false, null, mode, dry, 0, 0, 0, 0, 0,
            new Dictionary<string, long>(), null, false, null, 0, 0);
        try { r = r with { SizeBefore = new FileInfo(Paths.SessionsDb).Length }; } catch { }

        try
        {
            using var db = new SqliteConnection(
                $"Data Source={Paths.SessionsDb};Mode=ReadWrite;Pooling=false");
            db.Open();
            Exec(db, "PRAGMA busy_timeout=8000");

            var allSids = AllSids(db);
            r = r with { ProtectedCount = allSids.Count(prot.Contains) };

            // resolve the target message set per mode
            var deadSids = new List<string>();
            string msgWhere;
            if (mode == "dead")
            {
                using var cmd = db.CreateCommand();
                cmd.CommandText = "SELECT id FROM sessions";
                using var rd = cmd.ExecuteReader();
                while (rd.Read()) { var id = rd.GetString(0); if (!prot.Contains(id)) deadSids.Add(id); }
                if (!deadSids.Any())
                    return r with { Err = "no inactive sessions to prune" };
                msgWhere = $"session_id IN {InList(deadSids)}";
            }
            else if (mode == "age")
            {
                msgWhere = prot.Count > 0
                    ? $"created_at < {beforeTs} AND session_id NOT IN {InList(prot)}"
                    : $"created_at < {beforeTs}";
            }
            else if (mode == "keep")
            {
                msgWhere = ""; // per-sid loop below
            }
            else return r with { Err = "unknown mode " + mode };

            if (dry) return DryRun(db, r, mode, msgWhere, deadSids, prot, keepLast, beforeTs);

            // optional consistent backup (VACUUM INTO is WAL-safe and compacted)
            if (backup)
            {
                var bdir = Path.Combine(Paths.AppData, "backups");
                Directory.CreateDirectory(bdir);
                var bpath = Path.Combine(bdir,
                    $"sessions-{DateTime.Now:yyyyMMdd-HHmmss}.db");
                Exec(db, $"VACUUM INTO '{bpath.Replace("'", "''")}'");
                r = r with { Backup = bpath };
            }

            using var tx = db.BeginTransaction();
            long freed = 0;

            if (mode == "keep")
            {
                var sids = AllSids(db).Where(s => !prot.Contains(s)).ToList();
                foreach (var s in sids)
                {
                    freed += ScalarLong(db, tx,
                        "SELECT COALESCE(SUM(LENGTH(chat_message)),0) FROM message_nodes " +
                        "WHERE session_id=$s AND row_id NOT IN (SELECT row_id FROM message_nodes " +
                        "WHERE session_id=$s ORDER BY created_at DESC, row_id DESC LIMIT $k)",
                        ("$s", s), ("$k", keepLast));
                    var n = Exec(db,
                        "DELETE FROM message_nodes WHERE session_id=$s AND row_id NOT IN " +
                        "(SELECT row_id FROM message_nodes WHERE session_id=$s " +
                        "ORDER BY created_at DESC, row_id DESC LIMIT $k)",
                        tx, ("$s", s), ("$k", keepLast));
                    r = r with { MsgDeleted = r.MsgDeleted + n };
                    if (n > 0) r = r with { SessionsTouched = r.SessionsTouched + 1 };
                }
            }
            else
            {
                freed = ScalarLong(db, tx,
                    $"SELECT COALESCE(SUM(LENGTH(chat_message)),0) FROM message_nodes WHERE {msgWhere}");
                var n = Exec(db, $"DELETE FROM message_nodes WHERE {msgWhere}", tx);
                r = r with { MsgDeleted = n };
                if (mode == "dead")
                {
                    var cd = new Dictionary<string, long>();
                    foreach (var t in new[] { "live_row_times", "tool_call_state",
                        "prompt_history", "subagent_heads", "rendered_commits" })
                        try { cd[t] = Exec(db,
                            $"DELETE FROM {t} WHERE session_id IN {InList(deadSids)}", tx); }
                        catch { }
                    r = r with { ChildDeleted = cd, SessionsTouched = deadSids.Count };
                }
            }
            tx.Commit();
            r = r with { PayloadFreed = freed };

            try { Exec(db, "PRAGMA wal_checkpoint(TRUNCATE)"); } catch { }
            if (vacuum)
            {
                try { Exec(db, "VACUUM"); r = r with { Vacuumed = true }; }
                catch (Exception ve) { r = r with { VacuumErr = ve.Message }; }
                // VACUUM rewrites the db into the WAL — checkpoint again to
                // merge it back and truncate, else walBytes stays ~file size.
                try { Exec(db, "PRAGMA wal_checkpoint(TRUNCATE)"); } catch { }
            }
            try { r = r with { SizeAfter = new FileInfo(Paths.SessionsDb).Length }; } catch { }
            try { r = r with { WalAfter = new FileInfo(Paths.SessionsDb + "-wal").Length }; } catch { }
            return r with { Ok = true };
        }
        catch (Exception e) { return r with { Err = e.Message }; }
    }

    private static PruneResult DryRun(SqliteConnection db, PruneResult r,
        string mode, string msgWhere, List<string> deadSids,
        HashSet<string> prot, long keepLast, long beforeTs)
    {
        long freed = 0, msgs = 0; var cd = new Dictionary<string, long>();
        if (mode == "keep")
        {
            var sids = AllSids(db).Where(s => !prot.Contains(s)).ToList();
            foreach (var s in sids)
            {
                var n = ScalarLong(db, null,
                    "SELECT COUNT(*) FROM message_nodes WHERE session_id=$s AND row_id NOT IN " +
                    "(SELECT row_id FROM message_nodes WHERE session_id=$s " +
                    "ORDER BY created_at DESC, row_id DESC LIMIT $k)",
                    ("$s", s), ("$k", keepLast));
                msgs += n;
                if (n > 0) r = r with { SessionsTouched = r.SessionsTouched + 1 };
                freed += ScalarLong(db, null,
                    "SELECT COALESCE(SUM(LENGTH(chat_message)),0) FROM message_nodes " +
                    "WHERE session_id=$s AND row_id NOT IN (SELECT row_id FROM message_nodes " +
                    "WHERE session_id=$s ORDER BY created_at DESC, row_id DESC LIMIT $k)",
                    ("$s", s), ("$k", keepLast));
            }
        }
        else
        {
            msgs = ScalarLong(db, null,
                $"SELECT COUNT(*) FROM message_nodes WHERE {msgWhere}");
            freed = ScalarLong(db, null,
                $"SELECT COALESCE(SUM(LENGTH(chat_message)),0) FROM message_nodes WHERE {msgWhere}");
            if (mode == "dead")
            {
                foreach (var t in new[] { "live_row_times", "tool_call_state",
                    "prompt_history", "subagent_heads", "rendered_commits" })
                    try { cd[t] = ScalarLong(db, null,
                        $"SELECT COUNT(*) FROM {t} WHERE session_id IN {InList(deadSids)}"); }
                    catch { }
                r = r with { SessionsTouched = deadSids.Count };
            }
        }
        return r with { Ok = true, MsgDeleted = msgs, PayloadFreed = freed,
            ChildDeleted = cd };
    }

    private static List<string> AllSids(SqliteConnection db)
    {
        var sids = new List<string>();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT id FROM sessions";
        using var r = cmd.ExecuteReader();
        while (r.Read()) sids.Add(r.GetString(0));
        return sids;
    }

    private static int Exec(SqliteConnection db, string sql,
        System.Data.Common.DbTransaction? tx = null,
        params (string k, object v)[] ps)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = sql;
        if (tx != null) cmd.Transaction = (Microsoft.Data.Sqlite.SqliteTransaction)tx;
        foreach (var (k, v) in ps) cmd.Parameters.AddWithValue(k, v);
        cmd.CommandTimeout = 120;
        return cmd.ExecuteNonQuery();
    }

    private static long ScalarLong(SqliteConnection db,
        System.Data.Common.DbTransaction? tx, string sql,
        params (string k, object v)[] ps)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = sql;
        if (tx != null) cmd.Transaction = (Microsoft.Data.Sqlite.SqliteTransaction)tx;
        foreach (var (k, v) in ps) cmd.Parameters.AddWithValue(k, v);
        cmd.CommandTimeout = 120;
        var o = cmd.ExecuteScalar();
        return o is long l ? l : (o == null || o is DBNull ? 0 : Convert.ToInt64(o));
    }

    // Sessions with a live lock file → owner PID. The holder keeps the file
    // open (sharing denied), so: pid>0 = parsed a pid (check alive), pid=-1 =
    // file held open right now = LIVE lock, pid=0 = file readable but empty.
    public static Dictionary<string, int> LockPids()
    {
        var map = new Dictionary<string, int>();
        try
        {
            if (Directory.Exists(Paths.SessionLocks))
                foreach (var f in Directory.GetFiles(Paths.SessionLocks))
                {
                    var pid = 0;
                    try
                    {
                        using var fs = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.None);
                        using var sr = new StreamReader(fs);
                        int.TryParse(sr.ReadToEnd().Trim(), out pid);
                    }
                    catch (IOException) { pid = -1; }   // held open → live lock
                    catch { }
                    map[Path.GetFileNameWithoutExtension(f)] = pid;
                }
        }
        catch { }
        return map;
    }
}
