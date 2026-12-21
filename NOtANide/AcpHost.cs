using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace NOtANide;

// Owns `devin.exe acp` child processes — one per pane — and pumps NDJSON
// frames between their stdio and the webview. Zero protocol logic here:
// stdout lines go up verbatim; whatever JS sends goes down verbatim.
public sealed class AcpHost : IDisposable
{
    public event Action<string, string>? Frame;   // (paneId, stdout line)
    public event Action<string, string>? Stderr;  // (paneId, stderr line)
    public event Action<string, int>? Exited;     // (paneId, exitCode)

    private readonly ConcurrentDictionary<string, AcpProc> _procs = new();
    private readonly string _apiKey;

    public AcpHost(string? apiKey) => _apiKey = apiKey ?? "";

    public bool Spawn(string paneId, string[]? args = null, string? sshTarget = null, string? remoteBin = null)
    {
        // a registered-but-dead child must not short-circuit the spawn
        if (_procs.TryGetValue(paneId, out var stale))
        {
            if (!stale.Proc.HasExited) return true;
            _procs.TryRemove(paneId, out _);
            stale.Dispose();
        }
        var remote = !string.IsNullOrWhiteSpace(sshTarget);
        var wsl = remote && sshTarget!.StartsWith("wsl:", StringComparison.OrdinalIgnoreCase);
        var distro = wsl ? sshTarget![4..] : "";
        var exe = wsl ? @"C:\Windows\System32\wsl.exe"
            : remote ? @"C:\Windows\System32\OpenSSH\ssh.exe" : Paths.DevinExe;
        var logPath = Path.Combine(Paths.LogsDir, $"acp-{paneId}.log");
        var acpArgs = "acp" + (args is { Length: > 0 }
            ? " " + string.Join(" ", args.Select(a => a.Contains(' ') ? $"\"{a}\"" : a))
            : "");
        // remote agent = devin acp on the far host; NDJSON rides the ssh
        // channel. -T (no pty) keeps the pipe clean binary; BatchMode fails
        // fast instead of hanging on a password/2FA prompt (KeeAgent does auth).
        // wsl:<distro> targets spawn inside a WSL distro instead — same pipe.
        var bin = string.IsNullOrWhiteSpace(remoteBin) ? "devin" : remoteBin!;
        var argline = wsl
            ? $"-d {distro} -- {bin} {acpArgs}"
            : remote
            ? $"-T -o BatchMode=yes -o ConnectTimeout=10 {sshTarget} \"{bin} {acpArgs}\""
            : acpArgs;
        var psi = new ProcessStartInfo(exe, argline)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            // chisel's jsonrpc reader is strict UTF-8; without this an em-dash
            // in a prompt arrives as cp1252 and the agent process exits(1).
            StandardInputEncoding = new UTF8Encoding(false),
        };
        if (!string.IsNullOrEmpty(_apiKey))
            psi.Environment["WINDSURF_API_KEY"] = _apiKey;
        Process p;
        try { p = Process.Start(psi)!; }
        catch (Exception e)
        {
            Stderr?.Invoke(paneId, $"spawn failed ({exe}): {e.Message}");
            Exited?.Invoke(paneId, -1);
            return false;
        }
        var proc = new AcpProc(p, logPath);
        _procs[paneId] = proc;
        proc.Log($"--- spawned pid={p.Id} exe={exe}");

        _ = Task.Run(async () =>
        {
            try
            {
                while (await p.StandardOutput.ReadLineAsync() is { } line)
                {
                    if (line.Length == 0) continue;
                    proc.Log($"< {line}");
                    try { Frame?.Invoke(paneId, line); } catch { }
                }
            }
            catch { }
        });
        _ = Task.Run(async () =>
        {
            try
            {
                while (await p.StandardError.ReadLineAsync() is { } line)
                {
                    proc.Log($"! {line}");
                    try { Stderr?.Invoke(paneId, line); } catch { }
                }
            }
            catch { }
        });
        p.EnableRaisingEvents = true;
        p.Exited += (_, _) =>
        {
            proc.Log($"--- exited code={p.ExitCode}");
            try { Exited?.Invoke(paneId, p.ExitCode); } catch { }
        };
        return true;
    }

    public void Send(string paneId, string jsonLine)
    {
        if (!_procs.TryGetValue(paneId, out var proc)) return;
        try
        {
            proc.Log($"> {jsonLine}");
            proc.Proc.StandardInput.Write(jsonLine + "\n");
            proc.Proc.StandardInput.Flush();
        }
        catch (Exception e) { Stderr?.Invoke(paneId, $"stdin write: {e.Message}"); }
    }

    public void Kill(string paneId)
    {
        if (_procs.TryRemove(paneId, out var proc))
        {
            proc.Log("--- killed by host");
            try { proc.Proc.Kill(entireProcessTree: true); } catch { }
            proc.Dispose();
        }
    }

    public bool Alive(string paneId) =>
        _procs.TryGetValue(paneId, out var p) && !p.Proc.HasExited;

    // True when no pane agent is running — the "idle" state used to decide
    // when a full GC + working-set trim is safe.
    public bool NoLiveAgents
    {
        get
        {
            foreach (var p in _procs.Values)
                if (!p.Proc.HasExited) return false;
            return true;
        }
    }

    public void KillAll()
    {
        foreach (var k in _procs.Keys.ToList()) Kill(k);
    }

    // live paneId → child pid pairs, for the process inspector's tree labels
    public List<(string paneId, int pid)> AgentPids()
    {
        var rows = new List<(string, int)>();
        foreach (var kv in _procs)
            try { if (!kv.Value.Proc.HasExited) rows.Add((kv.Key, kv.Value.Proc.Id)); }
            catch { }
        return rows;
    }

    public long TotalWorkingSet()
    {
        long sum = 0;
        foreach (var p in _procs.Values)
            try { if (!p.Proc.HasExited) { p.Proc.Refresh(); sum += p.Proc.WorkingSet64; } } catch { }
        return sum;
    }

    public void Dispose()
    {
        foreach (var k in _procs.Keys) Kill(k);
    }

    private sealed class AcpProc : IDisposable
    {
        public readonly Process Proc;
        private readonly StreamWriter _log;
        public AcpProc(Process p, string logPath)
        {
            Proc = p;
            try { _log = new StreamWriter(logPath, append: true) { AutoFlush = true }; }
            catch { _log = StreamWriter.Null; }
        }
        public void Log(string s)
        {
            try { _log.WriteLine($"{DateTime.Now:HH:mm:ss.fff} {s}"); } catch { }
        }
        public void Dispose() { try { _log.Dispose(); } catch { } }
    }
}
