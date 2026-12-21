using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace NOtANide;

// Single floating viewer for transcript links — reused across clicks so link
// opens never spam browser tabs. Shares the app's WebView2 environment (and
// thus its user-data/profile), but is a separate top-level window.
public class BrowserWindow : Window
{
    private static BrowserWindow? _current;

    private readonly WebView2 _wv = new();
    private readonly TextBox _addr = new();
    private readonly CoreWebView2Environment _env;
    private string? _pendingUrl;

    private BrowserWindow(CoreWebView2Environment env)
    {
        _env = env;
        Title = "NOtANide";
        Width = 1100; Height = 780;
        MinWidth = 480; MinHeight = 320;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Color.FromRgb(0x13, 0x13, 0x15));
        Foreground = new SolidColorBrush(Color.FromRgb(0xd4, 0xd4, 0xd8));

        var dock = new DockPanel();
        var bar = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(0x19, 0x19, 0x1c)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(0x2a, 0x2a, 0x2e)),
            BorderThickness = new Thickness(0, 0, 0, 1),
            Padding = new Thickness(8, 5, 8, 5),
        };
        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var back = MkBtn("‹", "Back"); back.Click += (_, _) => { try { _wv.GoBack(); } catch { } };
        var fwd = MkBtn("›", "Forward"); fwd.Click += (_, _) => { try { _wv.GoForward(); } catch { } };
        var rel = MkBtn("↻", "Reload"); rel.Click += (_, _) => { try { _wv.Reload(); } catch { } };
        var ext = MkBtn("⧉", "Open in browser"); ext.FontSize = 13;
        ext.Click += (_, _) =>
        {
            var u = _addr.Text;
            if (u.StartsWith("http", StringComparison.OrdinalIgnoreCase))
                try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); } catch { }
        };
        Grid.SetColumn(back, 0); Grid.SetColumn(fwd, 1); Grid.SetColumn(rel, 2); Grid.SetColumn(ext, 4);

        _addr.VerticalContentAlignment = VerticalAlignment.Center;
        _addr.Background = new SolidColorBrush(Color.FromRgb(0x10, 0x10, 0x13));
        _addr.Foreground = Foreground;
        _addr.CaretBrush = Foreground;
        _addr.BorderBrush = new SolidColorBrush(Color.FromRgb(0x33, 0x33, 0x38));
        _addr.BorderThickness = new Thickness(1);
        _addr.Padding = new Thickness(8, 3, 8, 3);
        _addr.Margin = new Thickness(6, 0, 6, 0);
        _addr.FontSize = 12.5;
        _addr.ToolTip = "Address — Enter to navigate";
        _addr.KeyDown += (_, e) =>
        {
            if (e.Key == Key.Enter)
            {
                var u = _addr.Text.Trim();
                if (u.Length > 0 && !u.Contains(' ') && !u.Contains("://")) u = "https://" + u;
                if (Uri.TryCreate(u, UriKind.Absolute, out var uri)) NavigateTo(uri.ToString());
            }
        };
        Grid.SetColumn(_addr, 3);

        grid.Children.Add(back); grid.Children.Add(fwd); grid.Children.Add(rel);
        grid.Children.Add(_addr); grid.Children.Add(ext);
        bar.Child = grid;
        DockPanel.SetDock(bar, Dock.Top);
        dock.Children.Add(bar);
        dock.Children.Add(_wv);
        Content = dock;

        // links opened from inside the viewer stay in the viewer
        _wv.CoreWebView2InitializationCompleted += (_, e) =>
        {
            var core = _wv.CoreWebView2;
            if (!e.IsSuccess || core == null) return;
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                var u = e.Uri ?? "";
                if (u.StartsWith("http", StringComparison.OrdinalIgnoreCase)) core.Navigate(u);
            };
            core.SourceChanged += (_, e) => _addr.Text = _wv.Source?.ToString() ?? "";
            core.NavigationStarting += (_, _) => _addr.Text = "";
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = true;
            core.Settings.AreDevToolsEnabled = false;
        };
        Closed += (_, _) => { if (_current == this) _current = null; };
        Loaded += async (_, _) => await EnsureWeb();
        SourceInitialized += (_, _) =>
        {
            try
            {
                var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
                int dark = 1;
                DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int));
            }
            catch { }
        };
    }

    private static Button MkBtn(string text, string tip)
    {
        return new Button
        {
            Content = text,
            ToolTip = tip,
            Foreground = new SolidColorBrush(Color.FromRgb(0x9b, 0x9b, 0xa1)),
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0),
            Padding = new Thickness(7, 2, 7, 2),
            FontSize = 15,
            Cursor = Cursors.Arrow,
        };
    }

    private async Task EnsureWeb()
    {
        try
        {
            if (_wv.CoreWebView2 == null)
                await _wv.EnsureCoreWebView2Async(_env);
        }
        catch { }
        if (_pendingUrl != null && _wv.CoreWebView2 != null) { NavigateTo(_pendingUrl); _pendingUrl = null; }
    }

    public void NavigateTo(string url)
    {
        if (_wv.CoreWebView2 == null) { _pendingUrl = url; return; }
        _addr.Text = url;
        _wv.CoreWebView2.Navigate(url);
    }

    // One viewer per app — reuse across link clicks.
    public static void ShowOrNavigate(CoreWebView2Environment env, string url)
    {
        var w = _current ?? (_current = new BrowserWindow(env));
        w.NavigateTo(url);
        if (!w.IsVisible) w.Show();
        if (w.WindowState == WindowState.Minimized) w.WindowState = WindowState.Normal;
        w.Activate();
    }

    public static void CloseCurrent() { try { _current?.Close(); } catch { } }

    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
}
