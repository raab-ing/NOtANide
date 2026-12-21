using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace NOtANide;

// Filesystem / shell / http helpers for the UI bridge (skills & agent profile
// editors, @-file autocomplete, !-bash mode, MCP registry fetch). All of this
// is local-user trust level — the ACP agents we host can already exec the
// user's shell — so no sandboxing beyond output caps.
public static class FsBridge
{
    public sealed record FsEntry(string Name, bool Dir, long Size, long Mtime);

    public static List<FsEntry> List(string dir, int limit = 500)
    {
        var rows = new List<FsEntry>();
        try
        {
            foreach (var e in Directory.EnumerateFileSystemEntries(dir))
            {
                try
                {
                    var isDir = Directory.Exists(e);
                    long size = 0; DateTime mt;
                    if (isDir) mt = Directory.GetLastWriteTimeUtc(e);
                    else { var fi = new FileInfo(e); size = fi.Length; mt = fi.LastWriteTimeUtc; }
                    rows.Add(new FsEntry(Path.GetFileName(e), isDir, size,
                        new DateTimeOffset(mt).ToUnixTimeSeconds()));
                }
                catch { }
                if (rows.Count >= limit) break;
            }
            rows.Sort((a, b) => a.Dir != b.Dir ? (b.Dir ? 1 : -1)
                : string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        }
        catch { }
        return rows;
    }

    public static string? Read(string path, int capBytes = 512 * 1024)
    {
        try
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            var buf = new byte[Math.Min(capBytes, Math.Max(0, fs.Length))];
            var n = fs.Read(buf, 0, buf.Length);
            return Encoding.UTF8.GetString(buf, 0, n);
        }
        catch { return null; }
    }

    public static string? Write(string path, string content)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, content, new UTF8Encoding(false));
            return null;
        }
        catch (Exception e) { return e.Message; }
    }

    public sealed record ExecResult(int Code, string Stdout, string Stderr,
        bool TimedOut, int Ms);

    public static async Task<ExecResult> Exec(string cmd, string cwd, int timeoutMs = 30000)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            using var p = new Process();
            p.StartInfo = new ProcessStartInfo("cmd.exe", "/c " + cmd)
            {
                WorkingDirectory = Directory.Exists(cwd) ? cwd : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            p.Start();
            var so = p.StandardOutput.ReadToEndAsync();
            var se = p.StandardError.ReadToEndAsync();
            var exited = await Task.Run(() => p.WaitForExit(timeoutMs));
            if (!exited)
            {
                try { p.Kill(true); } catch { }
                return new ExecResult(-1, Cap(await so), Cap(await se), true, (int)sw.ElapsedMilliseconds);
            }
            return new ExecResult(p.ExitCode, Cap(await so), Cap(await se), false, (int)sw.ElapsedMilliseconds);
        }
        catch (Exception e)
        {
            return new ExecResult(-1, "", e.Message, false, (int)sw.ElapsedMilliseconds);
        }
    }

    private static string Cap(string s) =>
        s.Length > 64 * 1024 ? s[..(64 * 1024)] + "\n…(truncated)" : s;

    // Run `ssh -T -o BatchMode=yes <target> <remoteCmd>` — agent auth only
    // (KeeAgent), never a password prompt that would hang the bridge.
    public static async Task<ExecResult> RemoteExec(string target, string remoteCmd, int timeoutMs = 15000)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            // wsl:<distro> targets run the command inside a WSL distro
            // through wsl.exe instead of ssh — same stdout contract.
            var wsl = target.StartsWith("wsl:", StringComparison.OrdinalIgnoreCase);
            using var p = new Process();
            p.StartInfo = new ProcessStartInfo(
                wsl ? @"C:\Windows\System32\wsl.exe" : @"C:\Windows\System32\OpenSSH\ssh.exe",
                wsl ? $"-d {target[4..]} -- {remoteCmd}"
                    : $"-T -o BatchMode=yes -o ConnectTimeout=10 {target} \"{remoteCmd.Replace("\"", "\\\"")}\"")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            p.Start();
            var so = p.StandardOutput.ReadToEndAsync();
            var se = p.StandardError.ReadToEndAsync();
            var exited = await Task.Run(() => p.WaitForExit(timeoutMs));
            if (!exited)
            {
                try { p.Kill(true); } catch { }
                return new ExecResult(-1, Cap(await so), Cap(await se), true, (int)sw.ElapsedMilliseconds);
            }
            return new ExecResult(p.ExitCode, Cap(await so), Cap(await se), false, (int)sw.ElapsedMilliseconds);
        }
        catch (Exception e)
        {
            return new ExecResult(-1, "", e.Message, false, (int)sw.ElapsedMilliseconds);
        }
    }

    private static readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(15) };

    public sealed record HttpResult(int Status, string Body);

    public static async Task<HttpResult> HttpGet(string url)
    {
        try
        {
            if (!url.StartsWith("http://") && !url.StartsWith("https://"))
                return new HttpResult(0, "only http(s) urls");
            var r = await _http.GetAsync(url);
            var body = await r.Content.ReadAsStringAsync();
            if (body.Length > 1024 * 1024) body = body[..(1024 * 1024)];
            return new HttpResult((int)r.StatusCode, body);
        }
        catch (Exception e) { return new HttpResult(0, e.Message); }
    }

    // JSON helpers for mcp_config.json read/write from the UI side
    public static string? ReadJson(string path) => Read(path);

    public static string? WriteJsonMerge(string path, string serversJson)
    {
        try
        {
            JsonDocument doc;
            if (File.Exists(path))
            {
                try { doc = JsonDocument.Parse(File.ReadAllText(path)); }
                catch { doc = JsonDocument.Parse("{}"); }
            }
            else doc = JsonDocument.Parse("{}");

            using var add = JsonDocument.Parse(serversJson);
            var root = doc.RootElement.Clone();
            var dict = new Dictionary<string, JsonElement>();
            if (root.ValueKind == JsonValueKind.Object)
                foreach (var p in root.EnumerateObject()) dict[p.Name] = p.Value.Clone();
            if (!dict.TryGetValue("mcpServers", out var sv) || sv.ValueKind != JsonValueKind.Object)
                sv = JsonDocument.Parse("{}").RootElement;
            var servers = new Dictionary<string, JsonElement>();
            foreach (var p in sv.EnumerateObject()) servers[p.Name] = p.Value.Clone();
            if (add.RootElement.ValueKind == JsonValueKind.Object)
                foreach (var p in add.RootElement.EnumerateObject())
                {
                    if (p.Value.ValueKind == JsonValueKind.Null) servers.Remove(p.Name);
                    else servers[p.Name] = p.Value.Clone();
                }
            dict["mcpServers"] = JsonSerializer.SerializeToElement(servers);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonSerializer.Serialize(dict,
                new JsonSerializerOptions { WriteIndented = true }));
            return null;
        }
        catch (Exception e) { return e.Message; }
    }
}
