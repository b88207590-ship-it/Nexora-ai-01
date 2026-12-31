import AppKit
import SwiftUI

/// NEXORA ORBIT — Native macOS floating glass capsule (NSPanel).
/// Displays real-time execution state above normal windows using the
/// Burgundy + Black + Dark-Gold palette.
final class NexoraOrbitPanel: NSPanel {
    init(contentView: NSView) {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 260, height: 52),
            styleMask: [.nonactivatingPanel, .borderless],
            backing: .buffered,
            defer: false
        )
        level = .floating
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isMovableByWindowBackground = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        self.contentView = contentView
        if let screen = NSScreen.main?.visibleFrame {
            let x = screen.midX - frame.width / 2
            let y = screen.maxY - frame.height - 16
            setFrameOrigin(NSPoint(x: x, y: y))
        }
    }
}

struct NexoraOrbitView: View {
    let state: String
    let label: String
    let onPauseToggle: () -> Void
    let onStop: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Circle()
                .fill(state == "error" ? Color(red: 0.88, green: 0.43, blue: 0.49) : Color(red: 0.83, green: 0.69, blue: 0.41))
                .frame(width: 10, height: 10)
            Text(label)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(red: 0.95, green: 0.87, blue: 0.88))
                .lineLimit(1)
            Spacer()
            Button(action: onPauseToggle) {
                Image(systemName: state == "paused" ? "play.fill" : "pause.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Color(red: 0.83, green: 0.69, blue: 0.41))
            }
            .buttonStyle(.plain)
            Button(action: onStop) {
                Image(systemName: "stop.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Color(red: 0.88, green: 0.43, blue: 0.49))
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(Color(red: 0.08, green: 0.04, blue: 0.05).opacity(0.92))
        .overlay(
            Capsule()
                .stroke(Color(red: 0.83, green: 0.69, blue: 0.41).opacity(0.55), lineWidth: 1)
        )
        .clipShape(Capsule())
    }
}
