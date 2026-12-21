using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace NOtANide;

// Devin's IDE stores local-session annotations in the workbench state db
// (state.vscdb → ItemTable), NOT in sessions.db and not over ACP:
//   devin.desktopShell.localSessionAnnotations.<scope> =
//     { "devin-acp/devin-cli/<sid>": {folder, archived, done, parent} }
//   devin.desktopShell.localFolderDirectory.<scope> = ["name", ...]
// Scopes: "no-devin-account" and "org-<id>". We read all scopes merged and
// write back to every scope present so the IDE sees identical state.
public static class IdeState
{
    public sealed record Ann(string? Folder, bool Archived, bool Done, string? Parent);
    public sealed record Ghost(string Id, string? Title);

    private const string AnnPrefix = "devin.desktopShell.localSessionAnnotations.";
    private const string DirPrefix = "devin.desktopShell.localFolderDirectory.";
    private const string KeyPrefix = "devin-acp/devin-cli/";

    // parent values are stored as full session keys — callers want bare sids
    private static string? BareSid(string? key) => key is null ? null
        : key.StartsWith(KeyPrefix) ? key.Substring(KeyPrefix.Length)
        : key.Contains('/') ? key.Substring(key.LastIndexOf('/') + 1) : key;

    private static string DbPath => Path.Combine(
        System.Environment.GetFolderPath(System.Environment.SpecialFolder.ApplicationData),
        "Devin", "User", "globalStorage", "state.vscdb");

    public static bool Available => File.Exists(DbPath);
    public static string? LastError;

    private static SqliteConnection? OpenDb(bool write)
    {
        if (!Available) return null;
        try
        {
            var db = new SqliteConnection(
                $"Data Source={DbPath};Mode={(write ? "ReadWrite" : "ReadOnly")};Pooling=false");
            db.Open();
            using var c = db.CreateCommand();
            c.CommandText = "PRAGMA busy_timeout=4000";
            c.ExecuteNonQuery();
            return db;
        }
        catch (System.Exception e) { LastError = e.Message; return null; }
    }

    // sid (bare) → annotation; later scopes win on conflict (org scope last).
    public static Dictionary<string, Ann> ReadAnnotations()
    {
        var map = new Dictionary<string, Ann>();
        using var db = OpenDb(false);
        if (db is null) return map;
        try
        {
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT key, value FROM ItemTable WHERE key LIKE $p ORDER BY key";
            cmd.Parameters.AddWithValue("$p", AnnPrefix + "%");
            cmd.CommandTimeout = 5;
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                try
                {
                    using var doc = JsonDocument.Parse(r.GetString(1));
                    foreach (var prop in doc.RootElement.EnumerateObject())
                    {
                        var id = prop.Name.StartsWith(KeyPrefix) ? prop.Name.Substring(KeyPrefix.Length)
                               : prop.Name.Contains('/') ? prop.Name.Substring(prop.Name.LastIndexOf('/') + 1)
                               : prop.Name;
                        var v = prop.Value;
                        map[id] = new Ann(
                            v.TryGetProperty("folder", out var f) && f.ValueKind == JsonValueKind.String ? f.GetString() : null,
                            v.TryGetProperty("archived", out var a) && a.ValueKind == JsonValueKind.True,
                            v.TryGetProperty("done", out var d) && d.ValueKind == JsonValueKind.True,
                            v.TryGetProperty("parent", out var p) && p.ValueKind == JsonValueKind.String
                                ? BareSid(p.GetString()) : null);
                    }
                }
                catch { }
            }
            LastError = null;
        }
        catch (System.Exception e) { LastError = e.Message; }
        return map;
    }

    public static List<string> ReadFolderDirectory()
    {
        var names = new List<string>();
        using var db = OpenDb(false);
        if (db is null) return names;
        try
        {
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT value FROM ItemTable WHERE key LIKE $p";
            cmd.Parameters.AddWithValue("$p", DirPrefix + "%");
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                try
                {
                    foreach (var el in JsonDocument.Parse(r.GetString(0)).RootElement.EnumerateArray())
                        if (el.ValueKind == JsonValueKind.String && !names.Contains(el.GetString()!))
                            names.Add(el.GetString()!);
                }
                catch { }
            }
        }
        catch (System.Exception e) { LastError = e.Message; }
        return names;
    }

    // Set fields on one session's annotation in every annotation scope that
    // exists (IDE writes per-account; keeping them equal avoids divergence).
    // Null field = leave unchanged; pass folder:"" / parent:"" to clear.
    public static string? Annotate(string sid, string? folder, bool? archived, bool? done, string? parent)
    {
        using var db = OpenDb(true);
        if (db is null) return LastError ?? "state.vscdb unavailable";
        try
        {
            var scopes = new List<string>();
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT key FROM ItemTable WHERE key LIKE $p";
                cmd.Parameters.AddWithValue("$p", AnnPrefix + "%");
                using var r = cmd.ExecuteReader();
                while (r.Read()) scopes.Add(r.GetString(0));
            }
            if (scopes.Count == 0) scopes.Add(AnnPrefix + "no-devin-account");

            var key = KeyPrefix + sid;
            var folderUsed = folder;
            foreach (var scope in scopes)
            {
                Dictionary<string, JsonElement> obj;
                using (var cmd = db.CreateCommand())
                {
                    cmd.CommandText = "SELECT value FROM ItemTable WHERE key = $k";
                    cmd.Parameters.AddWithValue("$k", scope);
                    var raw = cmd.ExecuteScalar() as string;
                    obj = raw is null ? new Dictionary<string, JsonElement>()
                        : JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(raw)
                          ?? new Dictionary<string, JsonElement>();
                }

                var cur = obj.TryGetValue(key, out var ce) && ce.ValueKind == JsonValueKind.Object ? ce : (JsonElement?)null;
                string? curFolder = cur?.TryGetProperty("folder", out var f) == true && f.ValueKind == JsonValueKind.String ? f.GetString() : null;
                bool curArch = cur?.TryGetProperty("archived", out var a) == true && a.ValueKind == JsonValueKind.True;
                bool curDone = cur?.TryGetProperty("done", out var d) == true && d.ValueKind == JsonValueKind.True;
                string? curParent = cur?.TryGetProperty("parent", out var p) == true && p.ValueKind == JsonValueKind.String ? p.GetString() : null;
                folderUsed ??= curFolder; // capture for directory update

                var merged = new Dictionary<string, object?>
                {
                    ["folder"] = folder ?? curFolder,
                    ["archived"] = archived ?? curArch,
                    ["done"] = done ?? curDone,
                    ["parent"] = parent ?? curParent,
                };
                if (folder == "") merged["folder"] = null;
                if (parent == "") merged["parent"] = null;

                // serialize obj: JsonElement values re-emit as-is
                var all = new Dictionary<string, object?>();
                foreach (var kv in obj) all[kv.Key] = kv.Key == key ? null : (object?)kv.Value;
                all[key] = merged;
                var json = JsonSerializer.Serialize(all);

                using var w = db.CreateCommand();
                w.CommandText = "INSERT INTO ItemTable(key,value) VALUES($k,$v) " +
                                "ON CONFLICT(key) DO UPDATE SET value=$v";
                w.Parameters.AddWithValue("$k", scope);
                w.Parameters.AddWithValue("$v", json);
                w.ExecuteNonQuery();
            }
            SyncFolderDirectory(db, folderUsed);
            LastError = null;
            return null;
        }
        catch (System.Exception e) { LastError = e.Message; return e.Message; }
    }

    // The IDE derives the folder list from non-archived annotations when the
    // directory key is absent — mirror that so empty dirs self-heal.
    private static void SyncFolderDirectory(SqliteConnection db, string? hint)
    {
        try
        {
            var dirs = new List<string>();
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT key, value FROM ItemTable WHERE key LIKE $p";
                cmd.Parameters.AddWithValue("$p", DirPrefix + "%");
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    try
                    {
                        foreach (var el in JsonDocument.Parse(r.GetString(1)).RootElement.EnumerateArray())
                            if (el.ValueKind == JsonValueKind.String && !dirs.Contains(el.GetString()!))
                                dirs.Add(el.GetString()!);
                    }
                    catch { }
                }
            }
            if (hint is { Length: > 0 } && !dirs.Contains(hint)) dirs.Add(hint);
            var json = JsonSerializer.Serialize(dirs);
            var scopes = new List<string>();
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT key FROM ItemTable WHERE key LIKE $p";
                cmd.Parameters.AddWithValue("$p", DirPrefix + "%");
                using var r = cmd.ExecuteReader();
                while (r.Read()) scopes.Add(r.GetString(0));
            }
            if (scopes.Count == 0) scopes.Add(DirPrefix + "no-devin-account");
            foreach (var scope in scopes)
            {
                using var w = db.CreateCommand();
                w.CommandText = "INSERT INTO ItemTable(key,value) VALUES($k,$v) " +
                                "ON CONFLICT(key) DO UPDATE SET value=$v";
                w.Parameters.AddWithValue("$k", scope);
                w.Parameters.AddWithValue("$v", json);
                w.ExecuteNonQuery();
            }
        }
        catch { /* directory is advisory */ }
    }

    public static string? SetFolderDirectory(List<string> names)
    {
        using var db = OpenDb(true);
        if (db is null) return LastError ?? "state.vscdb unavailable";
        try
        {
            var scopes = new List<string>();
            using (var cmd = db.CreateCommand())
            {
                cmd.CommandText = "SELECT key FROM ItemTable WHERE key LIKE $p";
                cmd.Parameters.AddWithValue("$p", DirPrefix + "%");
                using var r = cmd.ExecuteReader();
                while (r.Read()) scopes.Add(r.GetString(0));
            }
            if (scopes.Count == 0) scopes.Add(DirPrefix + "no-devin-account");
            var json = JsonSerializer.Serialize(names);
            foreach (var scope in scopes)
            {
                using var w = db.CreateCommand();
                w.CommandText = "INSERT INTO ItemTable(key,value) VALUES($k,$v) " +
                                "ON CONFLICT(key) DO UPDATE SET value=$v";
                w.Parameters.AddWithValue("$k", scope);
                w.Parameters.AddWithValue("$v", json);
                w.ExecuteNonQuery();
            }
            return null;
        }
        catch (System.Exception e) { return e.Message; }
    }
}
