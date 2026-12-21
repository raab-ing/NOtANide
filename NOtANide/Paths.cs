using System.IO;

namespace NOtANide;

// Central path discovery — mirrors what devinGUI/src/paths.ts does.
public static class Paths
{
    public static string Home => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    public static string Roaming => Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    public static string Local => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

    // Our own writable data dir. NOTANIDE_APPDATA relocates the whole root
    // (state/logs/webview2) — lets a second test instance run parallel to a
    // live one without fighting over the webview profile lock.
    public static string AppData { get; } =
        !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("NOTANIDE_APPDATA"))
            ? Environment.GetEnvironmentVariable("NOTANIDE_APPDATA")!
            : Path.Combine(Roaming, "NOtANide");
    public static string LogsDir { get; } = Path.Combine(AppData, "logs");
    public static string StateFile { get; } = Path.Combine(AppData, "state.json");
    public static string WebViewUserData { get; } = Path.Combine(AppData, "webview2");

    // Devin's own stores (read-only for us).
    public static string SessionsDb { get; } = Path.Combine(Roaming, "Devin", "cli", "sessions.db");
    public static string SessionLocks { get; } = Path.Combine(Roaming, "Devin", "cli", "session_locks");
    public static string CredentialsToml { get; } = Path.Combine(Roaming, "devin", "credentials.toml");
    public static string UserConfig { get; } = Path.Combine(Roaming, "devin", "config.json");
    public static string McpConfig { get; } = Path.Combine(Roaming, "devin", "mcp_config.json");

    // devin.exe — env override, then the IDE-bundled binary, then PATH shim.
    public static string DevinExe
    {
        get
        {
            var env = Environment.GetEnvironmentVariable("NOTANIDE_DEVIN_EXE");
            if (!string.IsNullOrEmpty(env) && File.Exists(env)) return env;
            var bundled = Path.Combine(Local, "Programs", "Devin", "resources", "app",
                "extensions", "windsurf", "devin", "bin", "devin.exe");
            if (File.Exists(bundled)) return bundled;
            return "devin.exe"; // PATH fallback
        }
    }

    public static string UiDir
    {
        get
        {
            var env = Environment.GetEnvironmentVariable("NOTANIDE_UI_DIR");
            if (!string.IsNullOrEmpty(env) && Directory.Exists(env)) return env;
            // Dev loop: bin\<cfg>\netX\..\..\..\ui = the source ui/ next to the csproj,
            // so HTML/JS edits take effect on reload without a rebuild.
            var src = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "ui"));
            if (Directory.Exists(src)) return src;
            return Path.Combine(AppContext.BaseDirectory, "ui");
        }
    }

    public static void EnsureDirs()
    {
        // Renamed DevinSucks -> NOtANide: adopt the old data dir so state,
        // logs and the webview2 profile carry over instead of resetting.
        try
        {
            var old = Path.Combine(Roaming, "DevinSucks");
            if (!Directory.Exists(AppData) && Directory.Exists(old))
                Directory.Move(old, AppData);
        }
        catch { /* locked or partial — start fresh, state rebuilds */ }
        Directory.CreateDirectory(AppData);
        Directory.CreateDirectory(LogsDir);
    }

    // api_key / windsurf_api_key from credentials.toml — never logged.
    public static string? ReadApiKey() => ReadTomlValue("windsurf_api_key", "api_key");

    // api_server_url — sent in authenticate _meta alongside the key (mirrors
    // the IDE's windsurf-api-key auth so no browser PKCE flow is triggered).
    public static string? ReadApiServerUrl() => ReadTomlValue("api_server_url");

    private static string? ReadTomlValue(params string[] keys)
    {
        try
        {
            var toml = File.ReadAllText(CredentialsToml);
            foreach (var key in keys)
            {
                var m = System.Text.RegularExpressions.Regex.Match(
                    toml, "^" + key + @"\s*=\s*""([^""]+)""",
                    System.Text.RegularExpressions.RegexOptions.Multiline);
                if (m.Success) return m.Groups[1].Value;
            }
            return null;
        }
        catch { return null; }
    }
}
