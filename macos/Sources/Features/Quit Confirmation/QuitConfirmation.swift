import AppKit

@MainActor
final class QuitConfirmation {
    enum KeyAction: Equatable {
        case cancel
        case ignore
        case passThrough
    }

    private static let returnKey: UInt16 = 36
    private static let keypadEnterKey: UInt16 = 76
    private static let escapeKey: UInt16 = 53

    private(set) static var isPresenting = false
    private(set) static var isConfirmed = false

    let alert = NSAlert()
    let cancelButton: NSButton
    let quitButton: NSButton

    init(hasRunningSession: Bool) {
        alert.alertStyle = .warning
        alert.messageText = "本当にアプリを終了していいですか？"
        alert.informativeText = hasRunningSession
            ? "動いているセッションがあります。アプリを終了すると、動いているセッションも止まります。"
            : "アプリを終了すると、開いているセッションもすべて終わります。"

        cancelButton = alert.addButton(withTitle: "キャンセル")
        cancelButton.keyEquivalent = "\r"
        quitButton = alert.addButton(withTitle: "終了")
        quitButton.keyEquivalent = ""
        quitButton.hasDestructiveAction = true
        alert.window.initialFirstResponder = cancelButton
    }

    static func keyAction(keyCode: UInt16, modifiers: NSEvent.ModifierFlags, isRepeat: Bool) -> KeyAction {
        if isRepeat || modifiers.contains(.command) { return .ignore }
        switch keyCode {
        case returnKey, keypadEnterKey, escapeKey: return .cancel
        default: return .passThrough
        }
    }

    func filterKeyDown(_ event: NSEvent) -> NSEvent? {
        switch Self.keyAction(keyCode: event.keyCode, modifiers: event.modifierFlags, isRepeat: event.isARepeat) {
        case .cancel:
            cancelButton.performClick(nil)
            return nil
        case .ignore:
            return nil
        case .passThrough:
            return event
        }
    }

    /// AppKit kills the app without asking when `terminate:` arrives while
    /// `applicationShouldTerminate` is still running, so the dialog must open after it returns.
    func presentThenTerminate() {
        Self.isPresenting = true
        RunLoop.main.perform(inModes: [.common]) {
            MainActor.assumeIsolated {
                Self.isConfirmed = self.runModal()
                Self.isPresenting = false
                if Self.isConfirmed { NSApp.terminate(nil) }
            }
        }
    }

    func runModal() -> Bool {
        let monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { self.filterKeyDown($0) }
        defer { monitor.map(NSEvent.removeMonitor) }

        return alert.runModal() == .alertSecondButtonReturn
    }
}
