using System.IO;
using Microsoft.Data.Sqlite;

namespace NOtANide;

// Local cache for the MCP registry crawl — the registry API returns every
// published version of every server, so a full walk is hundreds of paged
// requests. Persist the deduped/latest-only list in SQLite so the panel
// opens instantly and the remote server sees a crawl at most once a day.
public static class RegistryCache
{
    private static string DbPath => Path.Combine(Paths.AppData, "notanide.db");

    public sealed record RegEntry(
        string Name, string Title, string Desc, string Ver,
        bool IsHttp, string Entry, string Cat, string Meta);

    private static SqliteConnection Open()
    {
        var db = new SqliteConnection($"Data Source={DbPath};Pooling=false");
        db.Open();
        using var mk = db.CreateCommand();
        mk.CommandText = """
            CREATE TABLE IF NOT EXISTS registry_cache (
              name TEXT PRIMARY KEY,
              title TEXT, descr TEXT, ver TEXT,
              is_http INTEGER, entry TEXT, cat TEXT,
              fetched_at INTEGER NOT NULL
            )
            """;
        mk.ExecuteNonQuery();
        // Enrichment column (repo/icon/site/pkg/published) — added later;
        // guarded ALTER so older caches upgrade in place.
        try
        {
            using var al = db.CreateCommand();
            al.CommandText = "ALTER TABLE registry_cache ADD COLUMN meta TEXT";
            al.ExecuteNonQuery();
        }
        catch { }
        return db;
    }

    public static (long At, List<RegEntry> Rows) Load()
    {
        var rows = new List<RegEntry>();
        long at = 0;
        try
        {
            using var db = Open();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "SELECT name,title,descr,ver,is_http,entry,cat,fetched_at,meta FROM registry_cache";
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                rows.Add(new RegEntry(
                    r.GetString(0), r.GetString(1), r.GetString(2), r.GetString(3),
                    r.GetInt32(4) != 0, r.GetString(5), r.GetString(6),
                    r.IsDBNull(8) ? "" : r.GetString(8)));
                var t = r.GetInt64(7);
                if (t > at) at = t;
            }
        }
        catch { }
        return (at, rows);
    }

    public static void Save(List<RegEntry> rows)
    {
        using var db = Open();
        using var tx = db.BeginTransaction();
        using (var del = db.CreateCommand())
        {
            del.Transaction = tx;
            del.CommandText = "DELETE FROM registry_cache";
            del.ExecuteNonQuery();
        }
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        using var ins = db.CreateCommand();
        ins.Transaction = tx;
        ins.CommandText = "INSERT OR REPLACE INTO registry_cache " +
            "(name,title,descr,ver,is_http,entry,cat,fetched_at,meta) " +
            "VALUES ($n,$t,$d,$v,$h,$e,$c,$f,$m)";
        var p = new SqliteParameter[9];
        foreach (var n in new[] { "$n", "$t", "$d", "$v", "$h", "$e", "$c", "$f", "$m" })
        {
            var sp = ins.CreateParameter();
            sp.ParameterName = n;
            ins.Parameters.Add(sp);
            p[ins.Parameters.Count - 1] = sp;
        }
        foreach (var e in rows)
        {
            p[0].Value = e.Name; p[1].Value = e.Title; p[2].Value = e.Desc;
            p[3].Value = e.Ver; p[4].Value = e.IsHttp ? 1 : 0;
            p[5].Value = e.Entry; p[6].Value = e.Cat; p[7].Value = now;
            p[8].Value = e.Meta;
            ins.ExecuteNonQuery();
        }
        tx.Commit();
    }
}
