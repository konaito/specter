// Entry point for running the Swift Testing tests in macos/Tests/AgentStatus without Xcode
// or the app. Arguments are passed to Swift Testing (for example `--filter <regex>`).
import Foundation
import Testing

@main struct AgentStatusTestRunner {
    static func main() async {
        let code: CInt = await Testing.__swiftPMEntryPoint(passing: nil)
        exit(code)
    }
}
