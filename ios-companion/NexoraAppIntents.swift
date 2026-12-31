import AppIntents
import Foundation

/// NEXORA SKY — iOS App Intents & Apple Shortcuts Integration.
/// Uses officially supported iOS entry points to invoke the central NEXORA SKY
/// web app or companion URL scheme (`/?sky=1&cmd=...`).
///
/// NOTE: iOS does NOT allow third-party apps to run permanent system-wide
/// floating overlays over other apps, unrestricted cursor control, or
/// always-on browser extensions.
@available(iOS 16.0, *)
struct RunNexoraCommandIntent: AppIntent {
    static var title: LocalizedStringResource = "Run NEXORA SKY Command"
    static var description = IntentDescription("Opens NEXORA SKY and runs a voice or text command.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Command")
    var command: String

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let base = "https://YOUR_NEXORA_APP_URL/"
        var components = URLComponents(string: base)
        components?.queryItems = [
            URLQueryItem(name: "sky", value: "1"),
            URLQueryItem(name: "cmd", value: command)
        ]
        // Pass deep link to host app / UIApplication.shared.open when wired in Xcode target.
        return .result(dialog: "Sending \"\(command)\" to NEXORA SKY.")
    }
}

@available(iOS 16.0, *)
struct NexoraShortcutsProvider: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: RunNexoraCommandIntent(),
            phrases: [
                "Ask \(.applicationName) to run a task",
                "Open \(.applicationName)"
            ],
            shortTitle: "NEXORA SKY",
            systemImageName: "sparkles"
        )
    }
}
