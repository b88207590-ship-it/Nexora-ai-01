using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace NexoraSky.WindowsCompanion;

/// <summary>
/// True topmost, click-through OS-level floating NEXORA ORBIT cursor.
/// Displays above Chrome, YouTube, Explorer, and desktop apps while SKY is ON,
/// moves to actual Win32 cursor coordinates, plays ripple animations on clicks,
/// and hides immediately when SKY is turned OFF.
/// </summary>
public partial class OrbitCursorWindow : Window
{
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_TRANSPARENT = 0x00000020;
    private const int WS_EX_TOOLWINDOW = 0x00000080;

    [DllImport("user32.dll")]
    private static extern int GetWindowLong(IntPtr hwnd, int index);

    [DllImport("user32.dll")]
    private static extern int SetWindowLong(IntPtr hwnd, int index, int newStyle);

    private readonly Storyboard _spinStoryboard;

    public OrbitCursorWindow()
    {
        InitializeComponent();

        var rotateAnim = new DoubleAnimation(0, 360, TimeSpan.FromSeconds(2.6))
        {
            RepeatBehavior = RepeatBehavior.Forever
        };
        Storyboard.SetTarget(rotateAnim, RingRotate);
        Storyboard.SetTargetProperty(rotateAnim, new PropertyPath(RotateTransform.AngleProperty));
        _spinStoryboard = new Storyboard();
        _spinStoryboard.Children.Add(rotateAnim);
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        var hwnd = new WindowInteropHelper(this).Handle;
        var style = GetWindowLong(hwnd, GWL_EXSTYLE);
        // Make overlay strictly click-through and excluded from Alt+Tab switcher.
        SetWindowLong(hwnd, GWL_EXSTYLE, style | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW);
    }

    public void MoveToScreenPoint(int xPx, int yPx)
    {
        Dispatcher.Invoke(() =>
        {
            Left = Math.Max(0, xPx - 14);
            Top = Math.Max(0, yPx - 14);
        });
    }

    public void SetAgentState(string state, string label)
    {
        Dispatcher.Invoke(() =>
        {
            StateLabel.Text = string.IsNullOrWhiteSpace(label) ? $"NEXORA ORBIT · {state}" : label;
            var lower = (state ?? "listening").ToLowerInvariant();
            if (lower is "thinking" or "executing" or "verifying")
            {
                StateDot.Fill = new SolidColorBrush(Color.FromRgb(0xA6, 0x4C, 0x61));
                OrbitRing.Stroke = new SolidColorBrush(Color.FromRgb(0xF1, 0xDD, 0xE0));
                _spinStoryboard.Begin(this, true);
            }
            else if (lower == "completed")
            {
                _spinStoryboard.Stop(this);
                StateDot.Fill = new SolidColorBrush(Color.FromRgb(0xF1, 0xDD, 0xE0));
                OrbitRing.Stroke = new SolidColorBrush(Color.FromRgb(0xD2, 0x8B, 0x96));
            }
            else if (lower == "error")
            {
                _spinStoryboard.Stop(this);
                StateDot.Fill = new SolidColorBrush(Color.FromRgb(0xD2, 0x8B, 0x96));
                OrbitRing.Stroke = new SolidColorBrush(Color.FromRgb(0xA6, 0x4C, 0x61));
            }
            else
            {
                _spinStoryboard.Stop(this);
                StateDot.Fill = new SolidColorBrush(Color.FromRgb(0xD2, 0x8B, 0x96));
                OrbitRing.Stroke = new SolidColorBrush(Color.FromRgb(0xD2, 0x8B, 0x96));
            }
        });
    }

    public void PlayClickRipple()
    {
        Dispatcher.Invoke(() =>
        {
            var scale = new DoubleAnimation(0.6, 3.0, TimeSpan.FromMilliseconds(480))
            {
                EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut }
            };
            var opacity = new DoubleAnimation(0.95, 0.0, TimeSpan.FromMilliseconds(480));
            RippleScale.BeginAnimation(ScaleTransform.ScaleXProperty, scale);
            RippleScale.BeginAnimation(ScaleTransform.ScaleYProperty, scale);
            RippleRing.BeginAnimation(OpacityProperty, opacity);
        });
    }
}
