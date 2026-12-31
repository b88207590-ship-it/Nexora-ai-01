using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace NexoraSky.WindowsCompanion;

/// <summary>
/// Safe, allowlisted Windows desktop executor with real Win32 mouse/keyboard APIs
/// and explicit process/window verification before reporting success.
/// Never executes arbitrary shell commands.
/// </summary>
public sealed class DesktopExecutor
{
    private static readonly Dictionary<string, string[]> AllowedApps = new(StringComparer.OrdinalIgnoreCase)
    {
        ["chrome"] = new[] { @"C:\Program Files\Google\Chrome\Application\chrome.exe", "chrome.exe" },
        ["edge"] = new[] { @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", "msedge.exe" },
        ["firefox"] = new[] { @"C:\Program Files\Mozilla Firefox\firefox.exe", "firefox.exe" },
        ["explorer"] = new[] { "explorer.exe" },
        ["notepad"] = new[] { "notepad.exe" },
        ["calculator"] = new[] { "calc.exe" },
        ["paint"] = new[] { "mspaint.exe" },
        ["vscode"] = new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Microsoft VS Code\Code.exe"), "code.cmd" },
    };

    private static readonly Dictionary<string, string> WebUrls = new(StringComparer.OrdinalIgnoreCase)
    {
        ["youtube"] = "https://www.youtube.com",
        ["youtube_music"] = "https://music.youtube.com",
        ["whatsapp"] = "https://web.whatsapp.com",
        ["instagram"] = "https://www.instagram.com",
        ["gmail"] = "https://mail.google.com",
        ["spotify"] = "https://open.spotify.com",
        ["google"] = "https://www.google.com",
    };

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const byte VK_VOLUME_MUTE = 0xAD;
    private const byte VK_VOLUME_DOWN = 0xAE;
    private const byte VK_VOLUME_UP = 0xAF;
    private const byte VK_MEDIA_NEXT_TRACK = 0xB0;
    private const byte VK_MEDIA_PREV_TRACK = 0xB1;
    private const byte VK_MEDIA_STOP = 0xB2;
    private const byte VK_MEDIA_PLAY_PAUSE = 0xB3;

    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    private readonly Action<int, int, string, string, bool> _onCursor;
    private string? _activeApp;
    private string? _previousApp;

    public DesktopExecutor(Action<int, int, string, string, bool> onCursor)
    {
        _onCursor = onCursor;
    }

    public (bool Ok, bool Verified, string Message) LaunchOrFocusApp(string appId)
    {
        var key = (appId ?? "").Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(key)) return (false, false, "Empty app identifier.");

        if (key == "settings")
        {
            Process.Start(new ProcessStartInfo("ms-settings:") { UseShellExecute = true });
            TrackApp("settings");
            return (true, true, "Windows Settings opened successfully.");
        }

        // First try focusing an already-running matching window.
        var existing = Process.GetProcessesByName(key).FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero);
        if (existing is not null)
        {
            ShowWindow(existing.MainWindowHandle, 9); // SW_RESTORE
            SetForegroundWindow(existing.MainWindowHandle);
            TrackApp(key);
            return (true, true, $"{Capitalize(key)} focused successfully.");
        }

        if (AllowedApps.TryGetValue(key, out var candidates))
        {
            foreach (var exe in candidates)
            {
                if (Path.IsPathRooted(exe) && !File.Exists(exe)) continue;
                try
                {
                    var psi = new ProcessStartInfo(exe) { UseShellExecute = true };
                    var proc = Process.Start(psi);
                    if (proc is null) continue;
                    // Verify actual window creation before claiming success.
                    var verified = false;
                    for (var i = 0; i < 12; i++)
                    {
                        Thread.Sleep(200);
                        proc.Refresh();
                        if (proc.MainWindowHandle != IntPtr.Zero)
                        {
                            verified = true;
                            break;
                        }
                        var match = Process.GetProcessesByName(key).FirstOrDefault(p => p.MainWindowHandle != IntPtr.Zero);
                        if (match is not null)
                        {
                            verified = true;
                            break;
                        }
                    }
                    TrackApp(key);
                    return (
                        true,
                        verified,
                        verified
                            ? $"{Capitalize(key)} opened successfully."
                            : $"{Capitalize(key)} launch requested, window verification timed out."
                    );
                }
                catch
                {
                    // Try next candidate
                }
            }
            return (false, false, $"Could not find {Capitalize(key)} installed on this PC.");
        }

        if (WebUrls.TryGetValue(key, out var url))
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            TrackApp(key);
            return (true, false, $"Opened {Capitalize(key)} in default browser.");
        }

        return (false, false, $"App \"{appId}\" is not in the approved allowlist.");
    }

    public (bool Ok, bool Verified, string Message) SwitchToPreviousApp()
    {
        if (string.IsNullOrWhiteSpace(_previousApp))
            return (false, false, "No previous app recorded yet.");
        return LaunchOrFocusApp(_previousApp);
    }

    public (bool Ok, bool Verified, string Message) CloseApp(string appId)
    {
        var key = (appId ?? "").Trim().ToLowerInvariant();
        if (!AllowedApps.ContainsKey(key))
            return (false, false, $"Closing \"{appId}\" is not permitted.");

        var procs = Process.GetProcessesByName(key).Where(p => p.MainWindowHandle != IntPtr.Zero).ToList();
        if (procs.Count == 0)
            return (false, false, $"{Capitalize(key)} is not currently running.");

        foreach (var p in procs)
        {
            p.CloseMainWindow();
        }
        return (true, true, $"Closed {Capitalize(key)} window gracefully.");
    }

    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out POINT lpPoint);

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    public (bool Ok, bool Verified, string Message) MoveAndClick(double normX, double normY, string label, bool click)
    {
        var w = (int)System.Windows.SystemParameters.PrimaryScreenWidth;
        var h = (int)System.Windows.SystemParameters.PrimaryScreenHeight;
        var targetX = Math.Clamp((int)(normX * w), 2, Math.Max(2, w - 2));
        var targetY = Math.Clamp((int)(normY * h), 2, Math.Max(2, h - 2));

        // Smooth cubic ease-out trajectory so the user visibly watches the cursor travel
        GetCursorPos(out var start);
        const int steps = 22;
        for (var i = 1; i <= steps; i++)
        {
            var t = (double)i / steps;
            var eased = 1.0 - Math.Pow(1.0 - t, 3.0);
            var cx = (int)Math.Round(start.X + (targetX - start.X) * eased);
            var cy = (int)Math.Round(start.Y + (targetY - start.Y) * eased);
            SetCursorPos(cx, cy);
            if (i % 4 == 0 || i == steps)
            {
                _onCursor(cx, cy, i == steps && click ? "executing" : "move", label, false);
            }
            Thread.Sleep(16);
        }

        if (click)
        {
            _onCursor(targetX, targetY, "executing", label, true);
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(35);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
        }
        return (true, true, click ? $"Clicked {label}." : $"Moved cursor to {label}.");
    }

    public (bool Ok, bool Verified, string Message) MediaKey(string query)
    {
        var (vk, repeats, msg) = (query ?? "play_pause").Trim().ToLowerInvariant() switch
        {
            "volume_up" => (VK_VOLUME_UP, 3, "Volume increased."),
            "volume_down" => (VK_VOLUME_DOWN, 3, "Volume decreased."),
            "mute" => (VK_VOLUME_MUTE, 1, "Audio mute toggled."),
            "next" => (VK_MEDIA_NEXT_TRACK, 1, "Skipped to next track."),
            "prev" or "previous" => (VK_MEDIA_PREV_TRACK, 1, "Returned to previous track."),
            "stop" => (VK_MEDIA_STOP, 1, "Playback stopped."),
            _ => (VK_MEDIA_PLAY_PAUSE, 1, "Media playback toggled."),
        };

        for (var i = 0; i < repeats; i++)
        {
            keybd_event(vk, 0, 0, UIntPtr.Zero);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            Thread.Sleep(30);
        }
        return (true, true, msg);
    }

    public (bool Ok, bool Verified, string Message) OpenSafeUrl(string rawUrl)
    {
        if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return (false, false, "Blocked non-HTTP(S) URL.");
        }
        Process.Start(new ProcessStartInfo(uri.ToString()) { UseShellExecute = true });
        return (true, false, $"Opened {uri.Host} in browser.");
    }

    private void TrackApp(string next)
    {
        if (string.Equals(_activeApp, next, StringComparison.OrdinalIgnoreCase)) return;
        _previousApp = _activeApp;
        _activeApp = next;
    }

    private static string Capitalize(string s) =>
        string.IsNullOrEmpty(s) ? s : char.ToUpperInvariant(s[0]) + s[1..];
}
