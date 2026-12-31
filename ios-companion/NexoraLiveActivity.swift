import ActivityKit
import SwiftUI
import WidgetKit

/// NEXORA ORBIT — iOS Live Activity & Dynamic Island Widget Extension.
/// Reflects active NEXORA SKY task state inside the iOS Dynamic Island and Lock Screen.
/// NOTE: Live Activities require an active user-initiated session and are managed by iOS lifecycle rules.
struct NexoraOrbitAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var stateLabel: String
        var commandText: String
        var progress: Double
    }
    var sessionName: String
}

@available(iOS 16.2, *)
struct NexoraOrbitLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: NexoraOrbitAttributes.self) { context in
            HStack {
                Circle()
                    .fill(Color(red: 0.83, green: 0.69, blue: 0.41))
                    .frame(width: 8, height: 8)
                VStack(alignment: .leading) {
                    Text(context.state.stateLabel)
                        .font(.caption.bold())
                        .foregroundColor(.white)
                    Text(context.state.commandText)
                        .font(.caption2)
                        .foregroundColor(.gray)
                        .lineLimit(1)
                }
                Spacer()
            }
            .padding()
            .activityBackgroundTint(Color(red: 0.08, green: 0.04, blue: 0.05))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text("NEXORA")
                        .font(.caption2.bold())
                        .foregroundColor(Color(red: 0.83, green: 0.69, blue: 0.41))
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.state.stateLabel)
                        .font(.caption2)
                        .foregroundColor(.white)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.commandText)
                        .font(.caption)
                        .lineLimit(1)
                }
            } compactLeading: {
                Circle()
                    .fill(Color(red: 0.83, green: 0.69, blue: 0.41))
                    .frame(width: 8, height: 8)
            } compactTrailing: {
                Text(context.state.stateLabel)
                    .font(.caption2)
                    .lineLimit(1)
            } minimal: {
                Image(systemName: "sparkles")
                    .foregroundColor(Color(red: 0.83, green: 0.69, blue: 0.41))
            }
        }
    }
}
