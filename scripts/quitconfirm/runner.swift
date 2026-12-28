// Entry point for running the Swift Testing tests in macos/Tests/QuitConfirmation without Xcode
// or the app. Arguments are passed to Swift Testing (for example `--filter <regex>`).
// An async main exits as soon as a modal session stops the main run loop, so run the loop here.
import Foundation
import Testing

@main struct QuitConfirmationTestRunner {
    static func main() {
        Task { @MainActor in
            let code: CInt = await Testing.__swiftPMEntryPoint(passing: nil)
            exit(code)
        }
        while true { RunLoop.main.run(until: .distantFuture) }
    }
}
