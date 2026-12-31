using System.Windows;

namespace NexoraSky.WindowsCompanion;

public partial class MainWindow : Window
{
    private readonly OrbitCursorWindow _orbitCursor;
    private readonly DesktopExecutor _executor;
    private readonly SkyBridgeClient _bridge;

    public MainWindow()
    {
        InitializeComponent();
        _orbitCursor = new OrbitCursorWindow();
        _executor = new DesktopExecutor((x, y, state, label, click) =>
        {
            _orbitCursor.MoveToScreenPoint(x, y);
            _orbitCursor.SetAgentState(state, label);
            if (click) _orbitCursor.PlayClickRipple();
        });
        _bridge = new SkyBridgeClient(_executor, _orbitCursor, msg =>
        {
            Dispatcher.Invoke(() => StatusText.Text = msg);
        });
    }

    private void OnStartClick(object sender, RoutedEventArgs e)
    {
        var url = WsUrlBox.Text.Trim();
        var token = TokenBox.Password.Trim();
        if (string.IsNullOrEmpty(token))
        {
            StatusText.Text = "Enter your one-time Device Pairing Token from NEXORA SKY settings.";
            return;
        }
        _orbitCursor.SetAgentState("listening", "NEXORA ORBIT · Listening");
        _orbitCursor.MoveToScreenPoint(
            (int)(SystemParameters.PrimaryScreenWidth * 0.78),
            (int)(SystemParameters.PrimaryScreenHeight * 0.72));
        _orbitCursor.Show();
        _bridge.Start(url, token);
    }

    private void OnStopClick(object sender, RoutedEventArgs e)
    {
        _bridge.Stop();
    }

    protected override void OnClosed(EventArgs e)
    {
        _bridge.Dispose();
        _orbitCursor.Close();
        base.OnClosed(e);
    }
}
