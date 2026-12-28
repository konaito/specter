import AppKit
import Testing
@testable import Ghostty

@MainActor
@Suite(.serialized)
struct QuitConfirmationTests {
    struct Key {
        let code: UInt16
        let characters: String
        var modifiers: NSEvent.ModifierFlags = []
        var isRepeat = false

        static let enter = Key(code: 36, characters: "\r")
        static let keypadEnter = Key(code: 76, characters: "\u{3}")
        static let escape = Key(code: 53, characters: "\u{1b}")
        static let space = Key(code: 49, characters: " ")
        static let letter = Key(code: 2, characters: "d")
        static let commandQ = Key(code: 12, characters: "q", modifiers: .command)
        static let commandQRepeat = Key(code: 12, characters: "q", modifiers: .command, isRepeat: true)
    }

    struct Outcome: Equatable {
        let quits: Bool
        let closedByInput: Bool
    }

    private func makeKeyWindow(_ window: NSWindow) {
        let base: AnyClass = object_getClass(window)!
        let name = "QuitConfirmationKeyWindow_" + NSStringFromClass(base)
        if let existing = NSClassFromString(name) {
            object_setClass(window, existing)
            return
        }

        let keyWindow: AnyClass = objc_allocateClassPair(base, name, 0)!
        let isKey: @convention(block) (NSWindow) -> Bool = { _ in true }
        class_addMethod(keyWindow, #selector(getter: NSWindow.isKeyWindow), imp_implementationWithBlock(isKey), "B@:")

        objc_registerClassPair(keyWindow)
        object_setClass(window, keyWindow)
    }

    private func present(_ action: @escaping @MainActor (QuitConfirmation) -> Void) -> Outcome {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let confirmation = QuitConfirmation(hasRunningSession: true)
        confirmation.alert.window.alphaValue = 0
        confirmation.alert.layout()
        makeKeyWindow(confirmation.alert.window)
        var timedOut = false

        let input = Timer(timeInterval: 0.1, repeats: false) { _ in
            MainActor.assumeIsolated { action(confirmation) }
        }
        let timeout = Timer(timeInterval: 0.6, repeats: false) { _ in
            MainActor.assumeIsolated {
                timedOut = true
                NSApp.abortModal()
            }
        }
        RunLoop.main.add(input, forMode: .modalPanel)
        RunLoop.main.add(timeout, forMode: .modalPanel)
        let quits = confirmation.runModal()
        input.invalidate()
        timeout.invalidate()
        confirmation.alert.window.orderOut(nil)
        return Outcome(quits: quits, closedByInput: !timedOut)
    }

    enum Delivery: CaseIterable {
        /// Through the event queue and the monitor that `runModal` installs. AppKit does not hand
        /// what passes the monitor to the window here, because the test process is never active.
        case eventQueue
        /// The way AppKit hands a key to the dialog of the active app.
        case activeWindow
    }

    private func press(_ keys: [Key], _ delivery: Delivery) -> Outcome {
        present { confirmation in
            let window = confirmation.alert.window
            for key in keys {
                let event = NSEvent.keyEvent(
                    with: .keyDown,
                    location: .zero,
                    modifierFlags: key.modifiers,
                    timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber,
                    context: nil,
                    characters: key.characters,
                    charactersIgnoringModifiers: key.characters,
                    isARepeat: key.isRepeat,
                    keyCode: key.code
                )!
                switch delivery {
                case .eventQueue:
                    NSApp.postEvent(event, atStart: false)
                case .activeWindow:
                    guard let passed = confirmation.filterKeyDown(event) else { continue }
                    if !window.performKeyEquivalent(with: passed) { window.firstResponder?.keyDown(with: passed) }
                }
            }
        }
    }

    @Test(arguments: Delivery.allCases) func returnCancels(delivery: Delivery) {
        #expect(press([.enter], delivery) == Outcome(quits: false, closedByInput: true))
    }

    @Test(arguments: Delivery.allCases) func keypadEnterCancels(delivery: Delivery) {
        #expect(press([.keypadEnter], delivery) == Outcome(quits: false, closedByInput: true))
    }

    @Test(arguments: Delivery.allCases) func escapeCancels(delivery: Delivery) {
        #expect(press([.escape], delivery) == Outcome(quits: false, closedByInput: true))
    }

    @Test(arguments: Delivery.allCases) func spaceDoesNotQuit(delivery: Delivery) {
        #expect(!press([.space], delivery).quits)
    }

    @Test func quitButtonHasNoKeyAndNoFocus() {
        var focused: NSResponder?
        let outcome = present { confirmation in
            focused = confirmation.alert.window.firstResponder
            #expect(confirmation.quitButton.keyEquivalent.isEmpty)
            #expect(focused !== confirmation.quitButton)
        }
        #expect(outcome == Outcome(quits: false, closedByInput: false))
    }

    @Test(arguments: Delivery.allCases) func letterKeepsDialogOpen(delivery: Delivery) {
        #expect(press([.letter], delivery) == Outcome(quits: false, closedByInput: false))
    }

    @Test(arguments: Delivery.allCases) func secondCommandQKeepsDialogOpen(delivery: Delivery) {
        #expect(press([.commandQ], delivery) == Outcome(quits: false, closedByInput: false))
    }

    @Test(arguments: Delivery.allCases) func heldCommandQKeepsDialogOpen(delivery: Delivery) {
        #expect(press(Array(repeating: .commandQRepeat, count: 8), delivery) == Outcome(quits: false, closedByInput: false))
    }

    @Test func clickingQuitQuits() {
        #expect(present { $0.quitButton.performClick(nil) } == Outcome(quits: true, closedByInput: true))
    }

    @Test func clickingCancelCancels() {
        #expect(present { $0.cancelButton.performClick(nil) } == Outcome(quits: false, closedByInput: true))
    }
}
