using System.IO;

namespace NOtANide;

// Tiny JSON file persistence for pane layout + UI prefs. The webview owns
// the shape — we just store/return the raw string.
public static class AppState
{
    public static string Get()
    {
        try { return File.ReadAllText(Paths.StateFile); }
        catch { return "{}"; }
    }

    public static void Set(string json)
    {
        try
        {
            Paths.EnsureDirs();
            File.WriteAllText(Paths.StateFile, json);
        }
        catch { }
    }
}
