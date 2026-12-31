using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace NexoraSky.WindowsCompanion;

/// <summary>
/// Dual authenticated bridge for the Windows .NET 8 WPF companion:
/// 1) Outbound WebSocket connection to NEXORA SKY (/api/sky/ws) with heartbeat & reconnect.
/// 2) Loopback-only authenticated HTTP endpoint (http://127.0.0.1:47821/) for direct
///    local commands with constant-time Bearer token validation.
/// </summary>
public sealed class SkyBridgeClient : IDisposable
{
    private readonly DesktopExecutor _executor;
    private readonly OrbitCursorWindow _cursor;
    private readonly Action<string> _onStatus;
    private readonly HashSet<string> _seenActionIds = new();
    private readonly object _seenLock = new();

    private CancellationTokenSource? _cts;
    private ClientWebSocket? _ws;
    private HttpListener? _localServer;
    private string _deviceToken = "";
    private bool _sessionActive;

    public SkyBridgeClient(DesktopExecutor executor, OrbitCursorWindow cursor, Action<string> onStatus)
    {
        _executor = executor;
        _cursor = cursor;
        _onStatus = onStatus;
    }

    public void Start(string serverWsUrl, string deviceToken)
    {
        Stop();
        _deviceToken = deviceToken.Trim();
        _cts = new CancellationTokenSource();
        var token = _cts.Token;

        _ = Task.Run(() => RunLocalLoopbackServer(token), token);
        _ = Task.Run(() => RunWebSocketLoop(serverWsUrl.Trim(), _deviceToken, token), token);
    }

    public void Stop()
    {
        _sessionActive = false;
        _cts?.Cancel();
        try { _ws?.Dispose(); } catch { }
        try { _localServer?.Stop(); } catch { }
        _cursor.Dispatcher.Invoke(() => _cursor.Hide());
        _onStatus("Disconnected · Cursor hidden");
    }

    private bool RememberActionId(string actionId)
    {
        if (string.IsNullOrEmpty(actionId)) return true;
        lock (_seenLock)
        {
            if (!_seenActionIds.Add(actionId)) return false;
            if (_seenActionIds.Count > 300) _seenActionIds.Clear();
            return true;
        }
    }

    private bool VerifyBearer(string? headerValue)
    {
        if (string.IsNullOrEmpty(_deviceToken) || string.IsNullOrEmpty(headerValue)) return false;
        const string prefix = "Bearer ";
        if (!headerValue.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
        var provided = Encoding.UTF8.GetBytes(headerValue[prefix.Length..].Trim());
        var expected = Encoding.UTF8.GetBytes(_deviceToken);
        return provided.Length == expected.Length && CryptographicOperations.FixedTimeEquals(provided, expected);
    }

    private async Task RunLocalLoopbackServer(CancellationToken ct)
    {
        _localServer = new HttpListener();
        _localServer.Prefixes.Add("http://127.0.0.1:47821/");
        try
        {
            _localServer.Start();
            while (!ct.IsCancellationRequested)
            {
                var ctx = await _localServer.GetContextAsync();
                if (!VerifyBearer(ctx.Request.Headers["Authorization"]))
                {
                    ctx.Response.StatusCode = 401;
                    await WriteJson(ctx.Response, new { ok = false, error = "Unauthorized" });
                    continue;
                }

                using var reader = new StreamReader(ctx.Request.InputStream, Encoding.UTF8);
                var body = await reader.ReadToEndAsync(ct);
                if (ctx.Request.Url?.AbsolutePath == "/health")
                {
                    await WriteJson(ctx.Response, new { ok = true, active = _sessionActive, platform = "windows-wpf-net8" });
                    continue;
                }

                using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);
                var res = ExecuteStepElement(doc.RootElement);
                await WriteJson(ctx.Response, new { ok = res.Ok, verified = res.Verified, message = res.Message });
            }
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            _onStatus($"Local bridge unavailable: {ex.Message}");
        }
    }

    private async Task RunWebSocketLoop(string serverWsUrl, string deviceToken, CancellationToken ct)
    {
        var delayMs = 1500;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                _ws = new ClientWebSocket();
                var sep = serverWsUrl.Contains('?') ? "&" : "?";
                var uri = new Uri($"{serverWsUrl}{sep}token={Uri.EscapeDataString(deviceToken)}&role=desktop&os=Windows-WPF-Net8&version=2.2.0");
                _onStatus("Connecting to NEXORA SKY…");
                await _ws.ConnectAsync(uri, ct);
                delayMs = 1500;
                _onStatus("Connected · Heartbeat active");

                var buffer = new byte[16384];
                while (_ws.State == WebSocketState.Open && !ct.IsCancellationRequested)
                {
                    var result = await _ws.ReceiveAsync(buffer, ct);
                    if (result.MessageType == WebSocketMessageType.Close) break;

                    var json = Encoding.UTF8.GetString(buffer, 0, result.Count);
                    using var doc = JsonDocument.Parse(json);
                    var root = doc.RootElement;
                    var mtype = root.TryGetProperty("type", out var tEl) ? tEl.GetString() : "";

                    if (mtype is "session_start" or "session_resume")
                    {
                        _sessionActive = true;
                        _cursor.Dispatcher.Invoke(() =>
                        {
                            _cursor.SetAgentState("listening", "NEXORA ORBIT · Listening");
                            _cursor.Show();
                        });
                    }
                    else if (mtype is "session_pause" or "session_stop" or "emergency_stop")
                    {
                        _sessionActive = false;
                        _cursor.Dispatcher.Invoke(() => _cursor.Hide());
                    }
                    else if (mtype == "execute_action" && _sessionActive && root.TryGetProperty("step", out var stepEl))
                    {
                        var actionId = root.TryGetProperty("actionId", out var aEl) ? aEl.GetString() ?? "" : "";
                        if (!RememberActionId(actionId)) continue;

                        var label = stepEl.TryGetProperty("label", out var lEl) ? lEl.GetString() ?? "Action" : "Action";
                        _cursor.SetAgentState("executing", label);
                        var res = ExecuteStepElement(stepEl);
                        _cursor.SetAgentState(res.Ok ? "completed" : "error", res.Message);

                        await SendJson(new
                        {
                            type = "action_result",
                            taskId = root.TryGetProperty("taskId", out var tid) ? tid.GetString() : null,
                            stepId = stepEl.TryGetProperty("id", out var sid) ? sid.GetString() : null,
                            actionId,
                            ok = res.Ok,
                            verified = res.Verified,
                            message = res.Message,
                        }, ct);

                        if (_sessionActive)
                            _cursor.SetAgentState("listening", "NEXORA ORBIT · Listening");
                    }
                }
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                _onStatus($"Reconnecting in {delayMs / 1000.0:0.0}s: {ex.Message}");
                await Task.Delay(delayMs, ct);
                delayMs = Math.Min(15000, (int)(delayMs * 1.6));
            }
        }
    }

    private (bool Ok, bool Verified, string Message) ExecuteStepElement(JsonElement step)
    {
        var type = step.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";
        return type switch
        {
            "open_app" => _executor.LaunchOrFocusApp(step.TryGetProperty("app", out var a) ? a.GetString() ?? "" : ""),
            "switch_app" => _executor.SwitchToPreviousApp(),
            "close_app" => _executor.CloseApp(step.TryGetProperty("app", out var ca) ? ca.GetString() ?? "" : ""),
            "navigate_url" => _executor.OpenSafeUrl(step.TryGetProperty("url", out var u) ? u.GetString() ?? "" : ""),
            "media_control" => _executor.MediaKey(step.TryGetProperty("query", out var q) ? q.GetString() ?? "play_pause" : "play_pause"),
            "click" or "click_element" => _executor.MoveAndClick(
                step.TryGetProperty("x", out var x) ? x.GetDouble() : 0.5,
                step.TryGetProperty("y", out var y) ? y.GetDouble() : 0.5,
                step.TryGetProperty("label", out var lbl) ? lbl.GetString() ?? "Click" : "Click",
                click: true),
            "move_mouse" => _executor.MoveAndClick(
                step.TryGetProperty("x", out var mx) ? mx.GetDouble() : 0.5,
                step.TryGetProperty("y", out var my) ? my.GetDouble() : 0.5,
                step.TryGetProperty("label", out var mlbl) ? mlbl.GetString() ?? "Move" : "Move",
                click: false),
            _ => (false, false, $"Unsupported action \"{type}\"."),
        };
    }

    private async Task SendJson(object payload, CancellationToken ct)
    {
        if (_ws?.State != WebSocketState.Open) return;
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload));
        await _ws.SendAsync(bytes, WebSocketMessageType.Text, true, ct);
    }

    private static async Task WriteJson(HttpListenerResponse resp, object payload)
    {
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload));
        resp.ContentType = "application/json";
        resp.ContentLength64 = bytes.Length;
        await resp.OutputStream.WriteAsync(bytes);
        resp.Close();
    }

    public void Dispose() => Stop();
}
