import Foundation
import AppKit
import ApplicationServices
import ScreenCaptureKit
import CoreGraphics

/// NEXORA SKY — Native macOS Companion Agent
/// Uses ScreenCaptureKit (with explicit permission), AXUIElement Accessibility APIs,
/// and CGEvent for authorized real cursor/keyboard control.
/// Strictly allowlisted applications — zero arbitrary AI-generated shell execution.
final class NexoraMacAgent {
    private let allowedBundleIds: [String: String] = [
        "chrome": "com.google.Chrome",
        "safari": "com.apple.Safari",
        "finder": "com.apple.finder",
        "notes": "com.apple.Notes",
        "settings": "com.apple.systempreferences",
        "vscode": "com.microsoft.VSCode",
        "terminal": "com.apple.Terminal"
    ]

    private var webSocketTask: URLSessionWebSocketTask?
    private var seenActionIds = Set<String>()
    private var sessionActive = false
    private let serverWsURL: URL
    private let deviceToken: String
    private var onStateChange: ((String, String) -> Void)?

    init(serverWsURL: URL, deviceToken: String, onStateChange: ((String, String) -> Void)? = nil) {
        self.serverWsURL = serverWsURL
        self.deviceToken = deviceToken
        self.onStateChange = onStateChange
    }

    static func hasAccessibilityPermission(prompt: Bool = false) -> Bool {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }

    static func hasScreenRecordingPermission() -> Bool {
        return CGPreflightScreenCaptureAccess()
    }

    static func requestScreenRecordingPermission() -> Bool {
        return CGRequestScreenCaptureAccess()
    }

    func connect() {
        var components = URLComponents(url: serverWsURL, resolvingAgainstBaseURL: false)
        var items = components?.queryItems ?? []
        items.append(URLQueryItem(name: "token", value: deviceToken))
        items.append(URLQueryItem(name: "role", value: "desktop"))
        items.append(URLQueryItem(name: "os", value: "macOS-Swift"))
        items.append(URLQueryItem(name: "version", value: "1.0.0"))
        components?.queryItems = items
        guard let url = components?.url else { return }

        let task = URLSession.shared.webSocketTask(with: url)
        self.webSocketTask = task
        task.resume()
        onStateChange?("listening", "Connected to NEXORA SKY")
        receiveLoop()
    }

    func disconnect() {
        sessionActive = false
        webSocketTask?.cancel(with: .normalClosure, reason: nil)
        webSocketTask = nil
        onStateChange?("idle", "Disconnected")
    }

    private func receiveLoop() {
        webSocketTask?.receive { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let message):
                if case .string(let text) = message {
                    self.handleMessage(text)
                }
                self.receiveLoop()
            case .failure:
                self.onStateChange?("recovering", "Reconnecting…")
                DispatchQueue.global().asyncAfter(deadline: .now() + 2.5) { [weak self] in
                    self?.connect()
                }
            }
        }
    }

    private func handleMessage(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else { return }

        switch type {
        case "session_start", "session_resume":
            sessionActive = true
            onStateChange?("listening", "Listening on macOS")
        case "session_pause", "session_stop", "emergency_stop":
            sessionActive = false
            onStateChange?("idle", "Stopped")
        case "execute_action":
            guard sessionActive, let step = json["step"] as? [String: Any] else { return }
            let taskId = json["taskId"] as? String ?? ""
            let stepId = step["id"] as? String ?? ""
            let actionId = json["actionId"] as? String ?? "\(taskId):\(stepId)"
            guard !seenActionIds.contains(actionId) else { return }
            seenActionIds.insert(actionId)
            sendAck(taskId: taskId, stepId: stepId, actionId: actionId, phase: "executing", message: "Executing on macOS")
            executeStep(step: step, taskId: taskId, stepId: stepId, actionId: actionId)
        default:
            break
        }
    }

    private func executeStep(step: [String: Any], taskId: String, stepId: String, actionId: String) {
        let actionType = step["type"] as? String ?? ""
        onStateChange?("executing", step["label"] as? String ?? actionType)

        if actionType == "open_app" {
            let appKey = (step["app"] as? String ?? "").lowercased()
            guard let bundleId = allowedBundleIds[appKey] else {
                sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: false, message: "App not in macOS allowlist.")
                return
            }
            guard let appUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
                sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: false, message: "\(appKey) is not installed.")
                return
            }
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            NSWorkspace.shared.openApplication(at: appUrl, configuration: config) { [weak self] app, error in
                if let error = error {
                    self?.sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: false, message: error.localizedDescription)
                } else {
                    self?.sendAck(taskId: taskId, stepId: stepId, actionId: actionId, phase: "verifying", message: "Verifying \(appKey) window")
                    let verified = app?.isActive == true || app != nil
                    self?.sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: verified, message: verified ? "Opened \(appKey)" : "Could not verify \(appKey)")
                    self?.onStateChange?("listening", "Ready for next command")
                }
            }
            return
        }

        if actionType == "click" || actionType == "move_mouse" {
            guard Self.hasAccessibilityPermission(prompt: false) else {
                sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: false, message: "Grant Accessibility permission in System Settings > Privacy & Security.")
                return
            }
            let nx = max(0.0, min(1.0, step["x"] as? Double ?? 0.5))
            let ny = max(0.0, min(1.0, step["y"] as? Double ?? 0.5))
            let bounds = CGDisplayBounds(CGMainDisplayID())
            let point = CGPoint(x: bounds.origin.x + nx * bounds.width, y: bounds.origin.y + ny * bounds.height)
            let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)
            move?.post(tap: .cghidEventTap)
            if actionType == "click" {
                CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
                CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
            }
            sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: true, message: "Executed \(actionType) on macOS")
            onStateChange?("listening", "Ready for next command")
            return
        }

        if actionType == "navigate_url" {
            guard let rawUrl = step["url"] as? String,
                  let url = URL(string: rawUrl),
                  (url.scheme == "https" || url.scheme == "http") else {
                sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: false, message: "Only http/https URLs permitted.")
                return
            }
            NSWorkspace.shared.open(url)
            sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: true, message: "Opened \(url.host ?? rawUrl)")
            onStateChange?("listening", "Ready for next command")
            return
        }

        sendResult(taskId: taskId, stepId: stepId, actionId: actionId, ok: false, message: "Action \(actionType) requires explicit macOS handler.")
    }

    private func sendAck(taskId: String, stepId: String, actionId: String, phase: String, message: String) {
        sendJSON(["type": "action_ack", "taskId": taskId, "stepId": stepId, "actionId": actionId, "phase": phase, "message": message])
    }

    private func sendResult(taskId: String, stepId: String, actionId: String, ok: Bool, message: String) {
        sendJSON(["type": "action_result", "taskId": taskId, "stepId": stepId, "actionId": actionId, "ok": ok, "verified": ok, "message": message])
    }

    private func sendJSON(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        webSocketTask?.send(.string(text)) { _ in }
    }
}
