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

    private func present(_ action: @escaping @MainActor (QuitConfirmation) -> Void) -> Outcome {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let confirmation = QuitConfirmation(hasRunningSession: true)
        confirmation.alert.window.alphaValue = 0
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

    private func press(_ keys: [Key]) -> Outcome {
        present { confirmation in
            for key in keys {
                for type in [NSEvent.EventType.keyDown, .keyUp] {
                    NSApp.postEvent(NSEvent.keyEvent(
                        with: type,
                        location: .zero,
                        modifierFlags: key.modifiers,
                        timestamp: ProcessInfo.processInfo.systemUptime,
                        windowNumber: confirmation.alert.window.windowNumber,
                        context: nil,
                        characters: key.characters,
                        charactersIgnoringModifiers: key.characters,
                        isARepeat: type == .keyDown && key.isRepeat,
                        keyCode: key.code
                    )!, atStart: false)
                }
            }
        }
    }

    @Test func returnCancels() {
        #expect(press([.enter]) == Outcome(quits: false, closedByInput: true))
    }

    @Test func keypadEnterCancels() {
        #expect(press([.keypadEnter]) == Outcome(quits: false, closedByInput: true))
    }

    @Test func escapeCancels() {
        #expect(press([.escape]) == Outcome(quits: false, closedByInput: true))
    }

    @Test func spaceDoesNotQuit() {
        #expect(!press([.space]).quits)
    }

    @Test func letterKeepsDialogOpen() {
        #expect(press([.letter]) == Outcome(quits: false, closedByInput: false))
    }

    @Test func secondCommandQKeepsDialogOpen() {
        #expect(press([.commandQ]) == Outcome(quits: false, closedByInput: false))
    }

    @Test func heldCommandQKeepsDialogOpen() {
        #expect(press(Array(repeating: .commandQRepeat, count: 8)) == Outcome(quits: false, closedByInput: false))
    }

    @Test func clickingQuitQuits() {
        #expect(present { $0.quitButton.performClick(nil) } == Outcome(quits: true, closedByInput: true))
    }

    @Test func clickingCancelCancels() {
        #expect(present { $0.cancelButton.performClick(nil) } == Outcome(quits: false, closedByInput: true))
    }
}
