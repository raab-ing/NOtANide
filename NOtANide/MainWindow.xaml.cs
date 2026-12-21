using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows;
using Microsoft.Web.WebView2.Core;

namespace NOtANide;

public partial class MainWindow : Window
{
    private readonly AcpHost _acp;
    private bool _linksExternal;
    private CoreWebView2Environment? _env;
    private CoreWebView2? _core;   // cached at init — the Web.CoreWebView2
                                   // property wrapper dies early on minimize
    private readonly JsonSerializerOptions _jsonOpts = new()
    {
        // camelCase so record fields (db.tail MsgRow) match what the JS reads;
        // anonymous payloads already spell their props camelCase — unaffected.
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public MainWindow()
    {
        Paths.EnsureDirs();
        InitializeComponent();
        _acp = new AcpHost(Paths.ReadApiKey());
        _acp.Frame += (pane, line) => Post(new { kind = "frame", pane, line });
        _acp.Stderr += (pane, line) => Post(new { kind = "stderr", pane, line });
        _acp.Exited += (pane, code) => Post(new { kind = "agentExit", pane, code });
        Loaded += async (_, _) => await InitWeb();
        Closed += (_, _) => { _acp.Dispose(); BrowserWindow.CloseCurrent(); };
        SizeChanged += (_, _) => SyncWebBounds();
        LocationChanged += (_, _) => SyncWebBounds();
        StateChanged += async (_, _) =>
        {
            SyncWebBounds();
            Post(new { kind = "winState", maximized = WindowState == WindowState.Maximized });
            // minimized = invisible: drop the renderer to Low memory target
            // (it trims working set) and collect the managed side. Suspend/
            // Resume isn't in this runtime — Low is the supported strategy.
            try
            {
                var core = _core;
                if (core == null) return;
                if (WindowState == WindowState.Minimized)
                {
                    TrimIdle();
                    core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Low;
                    Dbg("webview memory target -> Low");
                }
                else
                {
                    core.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal;
                    Dbg("webview memory target -> Normal");
                }
            }
            catch (Exception ex) { Dbg("webview mem-target failed: " + ex.Message); }
        };
        DarkTitleBar();
    }

    // The WebView2 controller's Bounds can lag the window on expansion —
    // the painted surface then stays at the old size (dead space on the
    // right/bottom). Force the sync: the WPF control keeps its controller in
    // a private field, found by type (survives SDK field renames). Bounds
    // are DIPs = WPF units. Plus a real layout pass so the control's own
    // internal sync also reruns, and a deferred retry for the
    // resize-completes-after-mouseup case.
    private void SyncWebBounds()
    {
        try
        {
            Web.InvalidateMeasure();
            Web.UpdateLayout();
            SyncControllerBounds();
            Dispatcher.BeginInvoke(new Action(SyncControllerBounds),
                System.Windows.Threading.DispatcherPriority.ApplicationIdle);
        }
        catch { }
    }

    private static readonly System.Reflection.FieldInfo? _ctlField =
        typeof(Microsoft.Web.WebView2.Wpf.WebView2)
            .GetFields(System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)
            .FirstOrDefault(f => f.FieldType == typeof(CoreWebView2Controller));

    private void SyncControllerBounds()
    {
        try
        {
            if (_ctlField?.GetValue(Web) is CoreWebView2Controller ctl)
            {
                var w = Math.Max(0, (int)Math.Round(Web.ActualWidth));
                var h = Math.Max(0, (int)Math.Round(Web.ActualHeight));
                var want = new System.Drawing.Rectangle(0, 0, w, h);
                if (ctl.Bounds != want)
                {
                    ctl.Bounds = want;
                    ctl.NotifyParentWindowPositionChanged();
                }
            }
        }
        catch { }
    }

    private async Task InitWeb()
    {
        var opts = new CoreWebView2EnvironmentOptions();
        var extra = Environment.GetEnvironmentVariable("NOTANIDE_WEBVIEW_ARGS");
        if (!string.IsNullOrEmpty(extra)) opts.AdditionalBrowserArguments = extra;
        var env = await CoreWebView2Environment.CreateAsync(userDataFolder: Paths.WebViewUserData, options: opts);
        _env = env;
        await Web.EnsureCoreWebView2Async(env);
        var core = _core = Web.CoreWebView2;
        _browserPid = (int)core.BrowserProcessId;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDevToolsEnabled = true;
        // MUST stay false: the webview child covers the whole window and on
        // runtime ≥155 it answers WM_NCHITTEST itself in BOTH modes — on=app-
        // region results (and its HTCAPTION doesn't even complete a move),
        // off=flat HTCLIENT. Either way WindowChrome's ResizeBorderThickness
        // never sees a hit → edge-resize dead. Everything non-client runs
        // through JS bridges instead: win.drag (caption) + win.resize (edges).
        core.Settings.IsNonClientRegionSupportEnabled = false;
        core.SetVirtualHostNameToFolderMapping("app.devinsucks", Paths.UiDir,
            CoreWebView2HostResourceAccessKind.Allow);
        core.NewWindowRequested += (_, e) =>
        {
            // transcript links (target=_blank) must not navigate the app —
            // default: reused in-app viewer; opt-in: default browser.
            var u = e.Uri ?? "";
            if (u.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                u.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                if (_linksExternal || _env == null)
                    try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); } catch { }
                else
                    BrowserWindow.ShowOrNavigate(_env, u);
            }
            e.Handled = true;
        };
        core.WebMessageReceived += OnWebMessage;
        // A page reload/navigation abandons every JS pane context — the ACP
        // children keyed to those paneIds become orphans that keep eating
        // memory forever. Kill them all before the new page loads.
        core.NavigationStarting += (_, e) =>
        {
            if (e.Uri.StartsWith("https://app.devinsucks/", StringComparison.OrdinalIgnoreCase))
                _acp.KillAll();
        };
        core.Navigate("https://app.devinsucks/index.html");
    }

    private void Post(object msg)
    {
        try
        {
            Dispatcher.Invoke(() =>
                Web.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(msg, _jsonOpts)));
        }
        catch { }
    }

    private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonDocument doc;
        try { doc = JsonDocument.Parse(e.WebMessageAsJson); }
        catch { return; }
        using (doc)
        {
            var root = doc.RootElement;
            var kind0 = root.TryGetProperty("kind", out var k0) ? k0.GetString() : "?";
            Dbg($"msg kind={kind0}");
            if (!root.TryGetProperty("kind", out var k)) return;
            var kind = k.GetString() ?? "";
            var pane = root.TryGetProperty("pane", out var p) ? p.GetString() ?? "" : "";
            var reqId = root.TryGetProperty("reqId", out var rq) ? rq.GetString() : null;
            switch (kind)
            {
                case "acp.spawn":
                    var spawnArgs = new List<string>();
                    if (root.TryGetProperty("args", out var arr) && arr.ValueKind == JsonValueKind.Array)
                        foreach (var it in arr.EnumerateArray()) spawnArgs.Add(it.GetString() ?? "");
                    string? spawnTarget = null, spawnBin = null;
                    if (root.TryGetProperty("host", out var hst) && hst.ValueKind == JsonValueKind.Object)
                    {
                        spawnTarget = hst.TryGetProperty("target", out var st) ? st.GetString() : null;
                        spawnBin = hst.TryGetProperty("bin", out var sb) ? sb.GetString() : null;
                    }
                    _acp.Spawn(pane, spawnArgs.ToArray(), spawnTarget, spawnBin);
                    break;
                case "acp.send":
                    if (root.TryGetProperty("line", out var line))
                        _acp.Send(pane, line.GetString() ?? "");
                    break;
                case "acp.kill":
                    _acp.Kill(pane);
                    break;
                case "acp.respawn":
                    _acp.Kill(pane);
                    _acp.Spawn(pane);
                    break;
                case "acp.killAll":
                    _acp.KillAll();
                    break;
                case "credentials":
                    Post(new { kind = "credentials", apiKey = Paths.ReadApiKey() ?? "", apiServerUrl = Paths.ReadApiServerUrl() ?? "", reqId });
                    break;
                case "pickFolder":
                    PickFolder();
                    break;
                case "openLogs":
                    try { Process.Start(new ProcessStartInfo(Paths.LogsDir) { UseShellExecute = true }); } catch { }
                    break;
                case "db.sessions":
                    SendSessions(reqId);
                    break;
                case "db.tail":
                    if (root.TryGetProperty("sid", out var sid))
                    {
                        var after = root.TryGetProperty("after", out var a) ? a.GetInt64() : 0;
                        var since = root.TryGetProperty("since", out var sn) ? sn.GetInt64() : 0;
                        var before = root.TryGetProperty("before", out var bf) ? bf.GetInt64() : 0;
                        var lim = root.TryGetProperty("limit", out var lm) ? Math.Clamp(lm.GetInt32(), 1, 1500) : 1500;
                        var rows = SessionsDb.TailMessages(sid.GetString() ?? "", after, since, lim, before);
                        Post(new { kind = "db.tail", sid = sid.GetString(), rows, reqId });
                    }
                    break;
                case "db.prompts":
                    if (root.TryGetProperty("sid", out var psid))
                        Post(new { kind = "db.prompts", reqId,
                            prompts = SessionsDb.Prompts(psid.GetString() ?? "") });
                    break;
                case "db.promptsAll":
                    var palim = root.TryGetProperty("limit", out var plm) ? plm.GetInt32() : 1000;
                    Post(new { kind = "db.promptsAll", reqId,
                        prompts = SessionsDb.AllPrompts(Math.Clamp(palim, 1, 4000)) });
                    break;
                case "db.setHidden":
                    if (root.TryGetProperty("sid", out var hsid))
                    {
                        var hid = root.TryGetProperty("hidden", out var hv) && hv.GetBoolean();
                        var err = SessionsDb.SetHidden(hsid.GetString() ?? "", hid);
                        Post(new { kind = "db.setHidden", reqId, err });
                    }
                    break;
                case "db.rename":
                    if (root.TryGetProperty("sid", out var rsid))
                    {
                        var title = root.TryGetProperty("title", out var tv) ? tv.GetString() : "";
                        var rerr = SessionsDb.Rename(rsid.GetString() ?? "", title ?? "");
                        Post(new { kind = "db.rename", reqId, err = rerr });
                    }
                    break;
                case "db.annotate":
                    if (root.TryGetProperty("sid", out var asid))
                    {
                        string? af = root.TryGetProperty("folder", out var fv) && fv.ValueKind == JsonValueKind.String ? fv.GetString() : null;
                        bool? aar = root.TryGetProperty("archived", out var av) && (av.ValueKind == JsonValueKind.True || av.ValueKind == JsonValueKind.False) ? av.GetBoolean() : null;
                        bool? adn = root.TryGetProperty("done", out var dv) && (dv.ValueKind == JsonValueKind.True || dv.ValueKind == JsonValueKind.False) ? dv.GetBoolean() : null;
                        string? ap = root.TryGetProperty("parent", out var pv) && pv.ValueKind == JsonValueKind.String ? pv.GetString() : null;
                        bool hasFolder = root.TryGetProperty("folder", out _);
                        bool hasParent = root.TryGetProperty("parent", out _);
                        var aerr = IdeState.Annotate(asid.GetString() ?? "",
                            hasFolder ? af : null, aar, adn, hasParent ? ap : null);
                        Post(new { kind = "db.annotate", reqId, err = aerr });
                    }
                    break;
                case "db.setFolders":
                    if (root.TryGetProperty("names", out var fnames))
                    {
                        var names = fnames.EnumerateArray().Select(x => x.GetString() ?? "").Where(x => x.Length > 0).ToList();
                        Post(new { kind = "db.setFolders", reqId, err = IdeState.SetFolderDirectory(names) });
                    }
                    break;
                case "db.subagents":
                    if (root.TryGetProperty("sid", out var sgsid))
                        Post(new { kind = "db.subagents", reqId,
                            rows = SessionsDb.Subagents(sgsid.GetString() ?? "") });
                    break;
                case "paths":
                    Post(new
                    {
                        kind = "paths", reqId,
                        appData = Paths.AppData,
                        devinData = Path.Combine(
                            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "devin"),
                        home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    });
                    break;
                case "fs.list":
                    {
                        var dir = root.TryGetProperty("dir", out var fd) ? fd.GetString() ?? "" : "";
                        Post(new { kind = "fs.list", reqId, entries = FsBridge.List(dir) });
                    }
                    break;
                case "fs.read":
                    {
                        var fp = root.TryGetProperty("path", out var fr) ? fr.GetString() ?? "" : "";
                        var t = FsBridge.Read(fp);
                        Post(new { kind = "fs.read", reqId, path = fp, text = t,
                            err = t == null ? "unreadable" : null });
                    }
                    break;
                case "fs.write":
                    {
                        var fp = root.TryGetProperty("path", out var fw) ? fw.GetString() ?? "" : "";
                        var ct = root.TryGetProperty("content", out var fc) ? fc.GetString() ?? "" : "";
                        Post(new { kind = "fs.write", reqId, path = fp, err = FsBridge.Write(fp, ct) });
                    }
                    break;
                case "fs.exists":
                    {
                        var fp = root.TryGetProperty("path", out var fe) ? fe.GetString() ?? "" : "";
                        var ok = File.Exists(fp) || Directory.Exists(fp);
                        Post(new { kind = "fs.exists", reqId, path = fp, exists = ok });
                    }
                    break;
                case "fs.pick":
                    {
                        var dlg = new Microsoft.Win32.OpenFileDialog
                        {
                            Multiselect = true,
                            Title = "Attach files",
                        };
                        var ok = dlg.ShowDialog(this) == true;
                        Post(new { kind = "fs.pick", reqId,
                            paths = ok ? dlg.FileNames : Array.Empty<string>() });
                    }
                    break;
                case "fs.save":
                    {
                        var dlg = new Microsoft.Win32.SaveFileDialog
                        {
                            Title = root.TryGetProperty("title", out var st2) ? st2.GetString() ?? "Save" : "Save",
                            FileName = root.TryGetProperty("name", out var sn) ? sn.GetString() ?? "" : "",
                            Filter = root.TryGetProperty("filter", out var sf) ? sf.GetString() ?? "All files|*.*" : "All files|*.*",
                        };
                        var ok = dlg.ShowDialog(this) == true;
                        Post(new { kind = "fs.save", reqId,
                            path = ok ? dlg.FileName : null });
                    }
                    break;
                case "mcp.write":
                    {
                        var fp = root.TryGetProperty("path", out var mw) ? mw.GetString() ?? "" : "";
                        var sv = root.TryGetProperty("servers", out var ms) ? ms.GetRawText() : "{}";
                        var merr = FsBridge.WriteJsonMerge(fp, sv);
                        Dbg($"mcp.write {fp} err={merr ?? "-"}");
                        Post(new { kind = "mcp.write", reqId, err = merr });
                    }
                    break;
                case "shell.exec":
                    {
                        var sc = root.TryGetProperty("cmd", out var sh) ? sh.GetString() ?? "" : "";
                        var sd = root.TryGetProperty("cwd", out var sdw) ? sdw.GetString() ?? "" : "";
                        var st = root.TryGetProperty("timeoutMs", out var stm) ? stm.GetInt32() : 30000;
                        Task.Run(async () =>
                        {
                            var res = await FsBridge.Exec(sc, sd, Math.Clamp(st, 1000, 120000));
                            Post(new { kind = "shell.exec", reqId, result = res });
                        });
                    }
                    break;
                case "remote.probe":
                    {
                        var pt = root.TryGetProperty("target", out var pt2) ? pt2.GetString() ?? "" : "";
                        var pb = root.TryGetProperty("bin", out var pb2) ? pb2.GetString() ?? "devin" : "devin";
                        Task.Run(async () =>
                        {
                            // echo proves ssh+auth; `command -v` reports whether the
                            // devin binary is present so the UI can say "install me"
                            // `&` separates in cmd AND backgrounds in sh — both emit
                            // __ok. `devin version || echo __nodevin` marks presence
                            // portably (works on Windows and Unix remotes alike).
                            var res = await FsBridge.RemoteExec(pt,
                                $"echo __ok & \"{pb}\" version || echo __nodevin & (uname -sm 2>/dev/null || ver)");
                            var ok = res.Stdout.Contains("__ok");
                            var hasDevin = ok && !res.Stdout.Contains("__nodevin");
                            // surface the agent's version + OS so the UI can show
                            // "connected · devin 3.0.215 · linux x64" instead of
                            // a bare latency. Lines carry our __ markers; strip them.
                            var ver = ""; var os = "";
                            var clean = res.Stdout.Split('\n')
                                .Select(l => l.Trim())
                                .Where(l => l.Length > 0 && !l.Contains("__"))
                                .ToList();
                            if (hasDevin && clean.Count > 0) ver = clean[0];
                            var ol = clean.FirstOrDefault(l =>
                                l.Contains("Linux") || l.Contains("Darwin") ||
                                l.Contains("Windows") || l.Contains("Version"));
                            if (ol != null && ol != ver) os = ol;
                            Post(new { kind = "remote.probe", reqId, up = ok, hasDevin,
                                ms = res.Ms, ver, os,
                                err = ok ? "" : (res.Stderr.Trim().Split('\n').LastOrDefault() ?? "unreachable") });
                        });
                    }
                    break;
                case "remote.list":
                    {
                        var lt = root.TryGetProperty("target", out var lt2) ? lt2.GetString() ?? "" : "";
                        var lb = root.TryGetProperty("bin", out var lb2) ? lb2.GetString() ?? "devin" : "devin";
                        var ld = root.TryGetProperty("dir", out var ld2) ? ld2.GetString() ?? "" : "";
                        Task.Run(async () =>
                        {
                            var cd = string.IsNullOrEmpty(ld) ? "" : $"cd \"{ld}\" && ";
                            var res = await FsBridge.RemoteExec(lt, $"{cd}\"{lb}\" list --format json", 20000);
                            Post(new { kind = "remote.list", reqId, code = res.Code,
                                stdout = res.Stdout, err = res.Stderr.Trim() });
                        });
                    }
                    break;
                case "remote.exec":
                    {
                        // Generic command on a remote agent host (!-bash on a
                        // remote session, remote fs listing). Runs through the
                        // host's ssh target with the session cwd pre-cd'd;
                        // `cd "<d>" && <cmd>` parses in cmd.exe and sh alike.
                        var xt = root.TryGetProperty("target", out var xt2) ? xt2.GetString() ?? "" : "";
                        var xc = root.TryGetProperty("cmd", out var xc2) ? xc2.GetString() ?? "" : "";
                        var xd = root.TryGetProperty("cwd", out var xd2) ? xd2.GetString() ?? "" : "";
                        var xm = root.TryGetProperty("timeoutMs", out var xtm) ? xtm.GetInt32() : 30000;
                        Task.Run(async () =>
                        {
                            var cd = string.IsNullOrEmpty(xd) ? "" : $"cd \"{xd}\" && ";
                            var res = await FsBridge.RemoteExec(xt, cd + xc, Math.Clamp(xm, 1000, 120000));
                            Post(new { kind = "remote.exec", reqId, result = res });
                        });
                    }
                    break;
                case "remote.flist":
                    {
                        // Directory listing on a remote host for @-autocomplete.
                        // Portable ls -Ap works on sh; cmd.exe lacks it, so fall
                        // back to `dir /b /a` when the host looks Windows-ish
                        // (caller passes shell="cmd" for those hosts).
                        var ft = root.TryGetProperty("target", out var ft2) ? ft2.GetString() ?? "" : "";
                        var fd = root.TryGetProperty("dir", out var fd2) ? fd2.GetString() ?? "" : "";
                        var fsh = root.TryGetProperty("shell", out var fsh2) ? fsh2.GetString() ?? "" : "";
                        Task.Run(async () =>
                        {
                            // cmd: dirs-then-__FILES-then-files so the caller can
                            // mark types; sh: ls -Ap marks dirs with a / suffix.
                            var listCmd = fsh == "cmd"
                                ? $"dir /b /ad \"{fd}\" & echo __FILES & dir /b /a-d \"{fd}\""
                                : $"ls -Ap \"{fd}\"";
                            var res = await FsBridge.RemoteExec(ft, listCmd, 15000);
                            Post(new { kind = "remote.flist", reqId, code = res.Code,
                                stdout = res.Stdout, err = res.Stderr.Trim() });
                        });
                    }
                    break;
                case "wsl.list":
                    {
                        // `wsl -l -q` emits UTF-16 distro names — decode locally
                        // and hand the UI clean strings for click-to-add.
                        Task.Run(() =>
                        {
                            var distros = new List<string>();
                            try
                            {
                                using var p = new System.Diagnostics.Process();
                                p.StartInfo = new System.Diagnostics.ProcessStartInfo(
                                    @"C:\Windows\System32\wsl.exe", "-l -q")
                                {
                                    RedirectStandardOutput = true,
                                    RedirectStandardError = true,
                                    UseShellExecute = false,
                                    CreateNoWindow = true,
                                    StandardOutputEncoding = Encoding.Unicode,
                                };
                                p.Start();
                                var so = p.StandardOutput.ReadToEnd();
                                p.WaitForExit(8000);
                                foreach (var ln in so.Split('\n'))
                                {
                                    var d = ln.Trim().TrimEnd('\0');
                                    if (d.StartsWith("(default)")) d = d[9..].Trim();
                                    if (d.Length > 0) distros.Add(d);
                                }
                            }
                            catch { }
                            Post(new { kind = "wsl.list", reqId, distros });
                        });
                    }
                    break;
                case "http.get":
                    {
                        var hu = root.TryGetProperty("url", out var hu2) ? hu2.GetString() ?? "" : "";
                        Task.Run(async () =>
                        {
                            var res = await FsBridge.HttpGet(hu);
                            Post(new { kind = "http.get", reqId, result = res });
                        });
                    }
                    break;
                case "db.stats":
                    {
                        var prot = ReadSids(root);
                        Task.Run(() =>
                        {
                            var st = SessionsDb.Stats(prot);
                            Post(new { kind = "db.stats", reqId, stats = st });
                        });
                    }
                    break;
                case "mcpreg.get":
                    Task.Run(() =>
                    {
                        var (at, rr) = RegistryCache.Load();
                        Post(new
                        {
                            kind = "mcpreg.get", reqId, at,
                            rows = rr.Select(e => new
                            {
                                name = e.Name, title = e.Title, desc = e.Desc,
                                ver = e.Ver, isHttp = e.IsHttp,
                                entry = e.Entry, cat = e.Cat, meta = e.Meta,
                            }),
                        });
                    });
                    break;
                case "mcpreg.set":
                    {
                        var rows = new List<RegistryCache.RegEntry>();
                        try
                        {
                            if (root.TryGetProperty("list", out var le) && le.ValueKind == JsonValueKind.Array)
                                foreach (var x in le.EnumerateArray())
                                    rows.Add(new RegistryCache.RegEntry(
                                        x.GetProperty("name").GetString() ?? "",
                                        x.TryGetProperty("title", out var t) ? t.GetString() ?? "" : "",
                                        x.TryGetProperty("desc", out var d) ? d.GetString() ?? "" : "",
                                        x.TryGetProperty("ver", out var v) ? v.GetString() ?? "" : "",
                                        x.TryGetProperty("isHttp", out var h) && h.GetBoolean(),
                                        x.TryGetProperty("entry", out var en) ? en.GetRawText() : "{}",
                                        x.TryGetProperty("cat", out var c) ? c.GetString() ?? "" : "",
                                        x.TryGetProperty("meta", out var mt) ? mt.GetString() ?? "" : ""));
                        }
                        catch (Exception ex) { Post(new { kind = "mcpreg.set", reqId, err = ex.Message }); break; }
                        Task.Run(() =>
                        {
                            try { RegistryCache.Save(rows); Post(new { kind = "mcpreg.set", reqId, ok = true }); }
                            catch (Exception ex) { Post(new { kind = "mcpreg.set", reqId, err = ex.Message }); }
                        });
                    }
                    break;
                case "db.sessstats":
                    Task.Run(() =>
                    {
                        var st = SessionsDb.CardStats();
                        Post(new { kind = "db.sessstats", reqId, rows = st });
                    });
                    break;
                case "db.prune":
                    {
                        var prot = ReadSids(root);
                        var mode = root.TryGetProperty("mode", out var mo) ? mo.GetString() ?? "" : "";
                        var beforeTs = root.TryGetProperty("beforeTs", out var bt) ? bt.GetInt64() : 0;
                        var keepLast = root.TryGetProperty("keepLast", out var kl) ? kl.GetInt64() : 0;
                        var backup = !root.TryGetProperty("backup", out var bk) || bk.GetBoolean();
                        var vacuum = root.TryGetProperty("vacuum", out var vc) && vc.GetBoolean();
                        var dry = root.TryGetProperty("dry", out var dr) && dr.GetBoolean();
                        Task.Run(() =>
                        {
                            var res = SessionsDb.Prune(mode, beforeTs, keepLast, prot, backup, vacuum, dry);
                            Dbg($"db.prune mode={mode} dry={dry} ok={res.Ok} msgs={res.MsgDeleted} err={res.Err ?? "-"}");
                            Post(new { kind = "db.prune", reqId, result = res });
                        });
                    }
                    break;
                case "state.get":
                    Post(new { kind = "state", json = AppState.Get(), reqId });
                    break;
                case "state.set":
                    if (root.TryGetProperty("json", out var js)) AppState.Set(js.GetString() ?? "{}");
                    break;
                case "memory":
                    SendMemory();
                    break;
                case "sys.procs":
                    SendProcs(reqId);
                    break;
                case "idleTrim":
                    TrimIdle();
                    break;
                case "devinInfo":
                    _ = DevinInfo();
                    break;
                case "jlog":
                    if (root.TryGetProperty("msg", out var jm)) Dbg("js: " + jm.GetString());
                    break;
                case "openExternal":
                    if (root.TryGetProperty("url", out var u))
                    {
                        var url = u.GetString() ?? "";
                        if (url.StartsWith("http://") || url.StartsWith("https://"))
                            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
                    }
                    break;
                case "linksExternal":
                    if (root.TryGetProperty("value", out var lv) &&
                        (lv.ValueKind == JsonValueKind.True || lv.ValueKind == JsonValueKind.False))
                        _linksExternal = lv.GetBoolean();
                    break;
                case "openPath":
                    if (root.TryGetProperty("path", out var pp))
                    {
                        var fp = pp.GetString() ?? "";
                        if (Directory.Exists(fp))
                            try { Process.Start(new ProcessStartInfo(fp) { UseShellExecute = true }); } catch { }
                    }
                    break;
                case "clipboard.read":
                    string clip = "";
                    try { clip = Clipboard.ContainsText() ? Clipboard.GetText() : ""; } catch { }
                    Post(new { kind = "clipboard.read", text = clip, reqId });
                    break;
                case "clipboard.write":
                    string cw = root.TryGetProperty("text", out var cwt) ? (cwt.GetString() ?? "") : "";
                    string? cwErr = null;
                    try { Clipboard.SetText(cw); } catch (Exception ex) { cwErr = ex.Message; }
                    Post(new { kind = "clipboard.write", err = cwErr, reqId });
                    break;
                case "browser.open":
                    if (root.TryGetProperty("url", out var bu) && _env != null)
                    {
                        var burl = bu.GetString() ?? "";
                        if (burl.StartsWith("http://") || burl.StartsWith("https://"))
                            Dispatcher.Invoke(() => BrowserWindow.ShowOrNavigate(_env, burl));
                    }
                    break;
                case "win.min":
                    Dispatcher.Invoke(() => SystemCommands.MinimizeWindow(this));
                    break;
                case "win.max":
                    Dispatcher.Invoke(() =>
                    {
                        if (WindowState == WindowState.Maximized) SystemCommands.RestoreWindow(this);
                        else SystemCommands.MaximizeWindow(this);
                    });
                    break;
                case "win.close":
                    Dispatcher.Invoke(() => SystemCommands.CloseWindow(this));
                    break;
                case "win.drag":
                    // mouse is already down on the page's drag region —
                    // release the webview's capture and start the native
                    // modal move loop (same mechanism a real caption uses)
                    Dispatcher.Invoke(() =>
                    {
                        ReleaseCapture();
                        SendMessage(new System.Windows.Interop.WindowInteropHelper(this).Handle,
                            WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
                    });
                    break;
                case "win.resize":
                    // pointerdown in the page's outer 8px edge strip — the
                    // webview child owns WM_NCHITTEST (runtime ≥155), so JS
                    // detects the zone and we enter the native modal sizing
                    // loop directly (zone = HTLEFT..HTBOTTOMRIGHT)
                    Dispatcher.Invoke(() =>
                    {
                        if (WindowState == WindowState.Maximized) return;
                        ReleaseCapture();
                        SendMessage(new System.Windows.Interop.WindowInteropHelper(this).Handle,
                            WM_NCLBUTTONDOWN, (IntPtr)root.GetProperty("zone").GetInt32(), IntPtr.Zero);
                    });
                    break;
                case "win.flash":
                    // turn ended / permission waiting while unfocused — flash
                    // the taskbar button until the user brings us forward
                    Dispatcher.Invoke(() =>
                    {
                        if (IsActive) return;
                        var fw = new FLASHWINFO { cbSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf<FLASHWINFO>(),
                            hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle,
                            dwFlags = FLASHW_TRAY | FLASHW_TIMERNOFG, uCount = 0, dwTimeout = 0 };
                        FlashWindowEx(ref fw);
                    });
                    break;
                case "win.title":
                    Dispatcher.Invoke(() =>
                    {
                        var t = root.GetProperty("title").GetString() ?? "NOtANide";
                        Title = t.Length > 80 ? t[..80] + "…" : t;
                    });
                    break;
                case "exit":
                    Dispatcher.Invoke(Close);
                    break;
            }
        }
    }

    private static List<string> ReadSids(JsonElement root)
    {
        var list = new List<string>();
        if (root.TryGetProperty("protect", out var pr) && pr.ValueKind == JsonValueKind.Array)
            foreach (var it in pr.EnumerateArray())
                if (it.GetString() is { } s && s.Length > 0) list.Add(s);
        return list;
    }

    private static void Dbg(string s)
    {
        try
        {
            File.AppendAllText(Path.Combine(Paths.LogsDir, "debug.log"),
                $"{DateTime.Now:HH:mm:ss.fff} {s}\n");
        }
        catch { }
    }

    private void SendSessions(string? reqId = null)
    {
        var rows = SessionsDb.ListSessions();
        var locks = SessionsDb.LockPids();
        var ann = IdeState.ReadAnnotations();
        var folders = IdeState.ReadFolderDirectory();
        var ids = new HashSet<string>(rows.Select(r => r.Id));
        var payload = rows.Select(r => new
        {
            id = r.Id, title = r.Title, dir = r.Dir, model = r.Model, mode = r.Mode,
            wdirs = r.WDirs,
            createdAt = r.CreatedAt, lastActivity = r.LastActivity,
            hidden = r.Hidden, locked = locks.ContainsKey(r.Id),
            lockPid = locks.TryGetValue(r.Id, out var lp) && lp > 0 ? lp : (int?)null,
            lockPidAlive = locks.TryGetValue(r.Id, out var lp2) && (lp2 == -1 || PidAlive(lp2)),
            // Devin's real annotations (state.vscdb) — folder/archive/done/parent
            folder = ann.TryGetValue(r.Id, out var a) ? a.Folder : null,
            annArchived = ann.TryGetValue(r.Id, out var a2) ? a2.Archived : false,
            done = ann.TryGetValue(r.Id, out var a3) && a3.Done,
            parent = ann.TryGetValue(r.Id, out var a4) ? a4.Parent : null,
        });
        // archived entries whose sessions.db row is gone — shown as ghosts
        var ghosts = ann.Where(kv => kv.Value.Archived && !ids.Contains(kv.Key))
            .Select(kv => new { id = kv.Key, ghost = true })
            .ToList();
        try
        {
            File.AppendAllText(Path.Combine(Paths.LogsDir, "debug.log"),
                $"{DateTime.Now:HH:mm:ss} db.sessions rows={rows.Count} err={SessionsDb.LastError ?? "-"}\n");
        }
        catch { }
        Post(new { kind = "db.sessions", rows = payload, ghosts, folders, reqId, err = SessionsDb.LastError, db = Paths.SessionsDb });
    }

    private int _browserPid;

    private static bool PidAlive(int pid)
    {
        if (pid <= 0) return false;
        try { using var p = Process.GetProcessById(pid); return !p.HasExited; }
        catch { return false; }
    }

    private DateTime _lastTrim = DateTime.MinValue;

    // With no agent children alive the app is idle: force the gen2/LOH
    // collect the runtime was deferring (zero memory pressure on a big
    // machine → GC never runs → WorkingSet stays high) and hand the pages
    // back. Bounded to one trim per 45 s so we don't fault on every poll.
    private void TrimIdle()
    {
        try
        {
            // db.tail JSON bursts are LOH-sized — compact it or the free
            // segments stay mapped forever
            System.Runtime.GCSettings.LargeObjectHeapCompactionMode =
                System.Runtime.GCLargeObjectHeapCompactionMode.CompactOnce;
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            EmptyWorkingSet(Process.GetCurrentProcess().Handle);
            _lastTrim = DateTime.UtcNow;
        }
        catch { }
    }

    [System.Runtime.InteropServices.DllImport("psapi.dll")]
    private static extern bool EmptyWorkingSet(IntPtr hProcess);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool ReleaseCapture();
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool FlashWindowEx(ref FLASHWINFO pwfi);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    private struct FLASHWINFO
    {
        public uint cbSize; public IntPtr hwnd; public uint dwFlags; public uint uCount; public uint dwTimeout;
    }
    private const uint FLASHW_TRAY = 0x00000002, FLASHW_TIMERNOFG = 0x0000000C;
    private const uint WM_NCLBUTTONDOWN = 0xA1;
    private const int HTCAPTION = 2;

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    private static extern bool GetSystemTimes(out FILETIME64 idle, out FILETIME64 kernel, out FILETIME64 user);

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    private struct MEMORYSTATUSEX
    {
        public uint dwLength, dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile,
                     ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    private struct FILETIME64
    {
        public uint lo, hi;
        public ulong U64 => ((ulong)hi << 32) | lo;
    }
    private ulong _cpuIdle0, _cpuTotal0;   // previous GetSystemTimes sample

    private void SendMemory()
    {
        try
        {
            // idle housekeeping: uncollected garbage only grows the number
            if (_acp.NoLiveAgents && DateTime.UtcNow - _lastTrim > TimeSpan.FromSeconds(45))
                TrimIdle();
            using var me = Process.GetCurrentProcess();
            // the honest number: our process + every descendant that isn't an
            // agent devin.exe subtree (WebView2 browser/gpu/renderer/utility/
            // crashpad + any other helper) + the agent devin.exe procs.
            var procs = SnapshotProcs();
            SampleProcCpu(procs);
            var agentPids = _acp.AgentPids().Select(a => a.pid).ToList();
            var excluded = new HashSet<int>(agentPids);
            foreach (var ap in agentPids)
                foreach (var d in DescendantsOf(ap, procs)) excluded.Add(d);
            long webviewWs = 0;
            foreach (var pid in DescendantsOf(me.Id, procs))
            {
                if (excluded.Contains(pid)) continue;
                try { using var p = Process.GetProcessById(pid); webviewWs += p.WorkingSet64; }
                catch { }
            }
            // system RAM + CPU (delta between samples) + devin db size
            long sysTotal = 0, sysAvail = 0;
            int memLoad = 0, cpuPct = -1;
            var sm = new MEMORYSTATUSEX { dwLength = (uint)System.Runtime.InteropServices.Marshal.SizeOf<MEMORYSTATUSEX>() };
            if (GlobalMemoryStatusEx(ref sm))
            {
                sysTotal = (long)sm.ullTotalPhys; sysAvail = (long)sm.ullAvailPhys;
                memLoad = (int)sm.dwMemoryLoad;
            }
            if (GetSystemTimes(out var idle, out var kern, out var user))
            {
                var i = idle.U64; var t = kern.U64 + user.U64;   // kernel already includes idle
                if (_cpuTotal0 > 0 && t > _cpuTotal0)
                    cpuPct = (int)Math.Max(0, Math.Min(100,
                        100.0 * (1.0 - (double)(i - _cpuIdle0) / (t - _cpuTotal0))));
                _cpuIdle0 = i; _cpuTotal0 = t;
            }
            long dbBytes = 0;
            try { dbBytes = new System.IO.FileInfo(Paths.SessionsDb).Length; } catch { }
            Post(new
            {
                kind = "memory",
                workingSet = me.WorkingSet64,
                webviewSet = webviewWs,
                agentSet = _acp.TotalWorkingSet(),
                gcHeap = GC.GetTotalMemory(false),
                sysTotal, sysAvail, memLoad, cpuPct, dbBytes,
            });
        }
        catch { }
    }

    // Toolhelp snapshot — pid -> (parent pid, exe name), one pass.
    private static Dictionary<int, (int ppid, string exe)> SnapshotProcs()
    {
        var map = new Dictionary<int, (int, string)>();
        var snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
        try
        {
            var e = new PROCESSENTRY32 { dwSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf<PROCESSENTRY32>() };
            if (Process32First(snap, ref e))
                do { map[(int)e.th32ProcessID] = ((int)e.th32ParentProcessID, e.szExeFile); }
                while (Process32Next(snap, ref e));
        }
        finally { CloseHandle(snap); }
        return map;
    }

    // Walk each chain to rootPid through a snapshot map.
    private static List<int> DescendantsOf(int rootPid, Dictionary<int, (int ppid, string exe)> parent)
    {
        var hit = new List<int>();
        if (rootPid <= 0) return hit;
        foreach (var pid in parent.Keys)
        {
            var cur = pid;
            for (var hops = 0; hops < 32; hops++)
            {
                if (!parent.TryGetValue(cur, out var info)) break;
                if (info.ppid == rootPid) { hit.Add(pid); break; }
                cur = info.ppid;
            }
        }
        return hit;
    }

    // CPU% per pid needs a prior sample — refresh on the SendMemory cadence
    // for every pid the process panel can show (devin* trees + our app tree).
    private readonly System.Collections.Concurrent.ConcurrentDictionary<int, (DateTime t, long cpuMs)> _cpuSamples = new();

    private void SampleProcCpu(Dictionary<int, (int ppid, string exe)> procs)
    {
        var roots = new HashSet<int>();
        foreach (var kv in procs)
            if (kv.Value.exe.StartsWith("devin", StringComparison.OrdinalIgnoreCase)) roots.Add(kv.Key);
        var set = new HashSet<int>(roots) { Environment.ProcessId };
        if (_browserPid > 0) set.Add(_browserPid);
        foreach (var r in roots) foreach (var d in DescendantsOf(r, procs)) set.Add(d);
        foreach (var d in DescendantsOf(Environment.ProcessId, procs)) set.Add(d);
        if (_browserPid > 0) foreach (var d in DescendantsOf(_browserPid, procs)) set.Add(d);
        var now = DateTime.UtcNow;
        foreach (var pid in set)
            try { using var p = Process.GetProcessById(pid); _cpuSamples[pid] = (now, (long)p.TotalProcessorTime.TotalMilliseconds); }
            catch { }
    }

    private void SendProcs(string? reqId)
    {
        _ = Task.Run(() =>
        {
            try
            {
                var procs = SnapshotProcs();
                var cmdlines = new Dictionary<int, string>();
                try
                {
                    using var searcher = new System.Management.ManagementObjectSearcher(
                        "SELECT ProcessId, CommandLine FROM Win32_Process");
                    foreach (System.Management.ManagementObject mo in searcher.Get())
                    {
                        var pid = Convert.ToInt32(mo["ProcessId"]);
                        cmdlines[pid] = mo["CommandLine"]?.ToString() ?? "";
                    }
                }
                catch { }
                var paneByPid = new Dictionary<int, string>();
                foreach (var (pane, pid) in _acp.AgentPids()) paneByPid[pid] = pane;
                var now = DateTime.UtcNow;

                // top-most devin* pids only — a devin child of a devin root
                // shows up inside its parent's subtree, not as a second tree
                bool hasDevinAncestor(int pid)
                {
                    var cur = pid;
                    for (var hops = 0; hops < 32; hops++)
                    {
                        if (!procs.TryGetValue(cur, out var info)) return false;
                        if (info.exe.StartsWith("devin", StringComparison.OrdinalIgnoreCase)) return true;
                        cur = info.ppid;
                    }
                    return false;
                }
                var devinRoots = procs
                    .Where(kv => kv.Value.exe.StartsWith("devin", StringComparison.OrdinalIgnoreCase)
                                 && !hasDevinAncestor(kv.Value.ppid))
                    .Select(kv => kv.Key).OrderBy(x => x).ToList();

                int? CpuPct(int pid, long cpuNowMs)
                {
                    if (!_cpuSamples.TryGetValue(pid, out var prev)) return null;
                    var wall = (now - prev.t).TotalMilliseconds;
                    if (wall <= 0) return null;
                    return (int)Math.Max(0, Math.Min(100,
                        (cpuNowMs - prev.cpuMs) * 100.0 / wall / Environment.ProcessorCount));
                }

                object Node(int pid, int depth)
                {
                    long ws = 0; long cpuMs = 0; int? pct = null;
                    try
                    {
                        using var p = Process.GetProcessById(pid);
                        p.Refresh();
                        ws = p.WorkingSet64; cpuMs = (long)p.TotalProcessorTime.TotalMilliseconds;
                        pct = CpuPct(pid, cpuMs);
                    }
                    catch { }
                    cmdlines.TryGetValue(pid, out var cl);
                    var o = new Dictionary<string, object?>
                    {
                        ["pid"] = pid, ["ppid"] = procs.TryGetValue(pid, out var inf) ? inf.ppid : 0,
                        ["exe"] = procs.TryGetValue(pid, out var inf2) ? inf2.exe : "?",
                        ["ws"] = ws, ["cpu"] = pct, ["depth"] = depth,
                    };
                    if (!string.IsNullOrEmpty(cl)) o["cmdline"] = cl;
                    return o;
                }

                // BFS subtree as a flat depth-tagged list, parent before child
                List<object> Subtree(int root)
                {
                    var rows = new List<object>();
                    var seen = new HashSet<int> { root };
                    var frontier = new List<(int pid, int depth)> { (root, 0) };
                    while (frontier.Count > 0 && rows.Count < 500)
                    {
                        var next = new List<(int, int)>();
                        foreach (var (pid, depth) in frontier)
                        {
                            rows.Add(Node(pid, depth));
                            foreach (var kv in procs)
                                if (kv.Value.ppid == pid && seen.Add(kv.Key))
                                    next.Add((kv.Key, depth + 1));
                        }
                        frontier = next;
                    }
                    return rows;
                }

                var roots = new List<object>();
                var claimed = new HashSet<int>();
                foreach (var r in devinRoots)
                {
                    var kids = Subtree(r);
                    foreach (var k in kids) claimed.Add((int)((Dictionary<string, object?>)k)["pid"]!);
                    var ro = new Dictionary<string, object?> { ["pid"] = r, ["kids"] = kids };
                    if (paneByPid.TryGetValue(r, out var pane)) ro["paneId"] = pane;
                    roots.Add(ro);
                }
                // our own app tree, minus anything a devin tree already claimed
                var appRoots = new List<int> { Environment.ProcessId };
                if (_browserPid > 0) appRoots.Add(_browserPid);
                var appSet = new HashSet<int>(appRoots);
                foreach (var r in appRoots) foreach (var d in DescendantsOf(r, procs)) appSet.Add(d);
                var appKids = new List<object>();
                foreach (var pid in appSet.OrderBy(x => x))
                    if (!claimed.Contains(pid))
                    {
                        var ppid = procs.TryGetValue(pid, out var inf) ? inf.ppid : 0;
                        appKids.Add(Node(pid, appSet.Contains(ppid) ? 1 : 0));
                    }
                roots.Add(new { pid = Environment.ProcessId, app = true, kids = appKids });

                Post(new { kind = "sys.procs", roots, reqId });
            }
            catch (Exception e) { Post(new { kind = "sys.procs", err = e.Message, reqId }); }
        });
    }

    private const uint TH32CS_SNAPPROCESS = 2;
    [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
    private static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 e);
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
    private static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 e);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr h);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential, CharSet = System.Runtime.InteropServices.CharSet.Auto)]
    private struct PROCESSENTRY32
    {
        public uint dwSize, cntUsage, th32ProcessID;
        public UIntPtr th32DefaultHeapID;
        public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    private async Task DevinInfo()
    {
        string exe = Paths.DevinExe, version = "";
        try
        {
            var psi = new ProcessStartInfo(exe, "version")
            {
                RedirectStandardOutput = true, RedirectStandardError = true,
                UseShellExecute = false, CreateNoWindow = true
            };
            var p = Process.Start(psi);
            if (p != null)
            {
                version = (await p.StandardOutput.ReadToEndAsync()).Trim();
                await p.WaitForExitAsync();
            }
        }
        catch (Exception e) { version = $"error: {e.Message}"; }
        Post(new { kind = "devinInfo", exe, version });
    }

    private void PickFolder()
    {
        var dlg = new Microsoft.Win32.OpenFolderDialog
        {
            Title = "Choose workspace folder",
            Multiselect = false
        };
        if (dlg.ShowDialog(this) == true)
            Post(new { kind = "folder", path = dlg.FolderName });
    }

    // Immersive dark title bar (Win11/dark-aware Win10).
    private void DarkTitleBar()
    {
        try
        {
            SourceInitialized += (_, _) =>
            {
                var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
                int dark = 1;
                DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int)); // DWMWA_USE_IMMERSIVE_DARK_MODE
            };
        }
        catch { }
    }

    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
