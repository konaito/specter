import Foundation
import Testing
@testable import Ghostty

struct ForegroundProcessTests {
    private func withGroup<T>(_ arguments: [String], _ body: (pid_t) -> T) throws -> T {
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETPGROUP))
        posix_spawnattr_setpgroup(&attributes, 0)

        var argv: [UnsafeMutablePointer<CChar>?] = arguments.map { strdup($0) }
        argv.append(nil)
        defer { argv.forEach { free($0) } }
        var pid: pid_t = 0
        try #require(posix_spawn(&pid, arguments[0], nil, &attributes, argv, environ) == 0)
        defer {
            kill(-pid, SIGKILL)
            waitpid(pid, nil, 0)
        }
        usleep(300_000)
        return body(pid)
    }

    @Test(arguments: ["login", "zsh", "-zsh", "bash", "fish"])
    func shellsAndLoginAreIdle(name: String) {
        #expect(ForegroundProcess(pid: 1, name: name).isShellOrLogin)
    }

    @Test(arguments: ["2.1.358", "node", "ssh", "vim", "sleep"])
    func otherProgramsAreSessions(name: String) {
        #expect(!ForegroundProcess(pid: 1, name: name).isShellOrLogin)
    }

    @Test func programInForegroundIsRunning() throws {
        #expect(try withGroup(["/bin/sleep", "30"]) { ForegroundProcess.isSessionRunning(inGroup: $0) })
    }

    @Test func programBehindShellLeaderIsRunning() throws {
        #expect(try withGroup(["/bin/bash", "-c", "sleep 30; true"]) { ForegroundProcess.isSessionRunning(inGroup: $0) })
    }

    @Test func shellAloneIsNotRunning() throws {
        #expect(try withGroup(["/bin/bash", "-c", "kill -STOP $$; true"]) { pgid in
            ForegroundProcess.members(ofGroup: pgid).map(\.pid) == [pgid]
                && !ForegroundProcess.isSessionRunning(inGroup: pgid)
        })
    }

    @Test func missingGroupIsNotRunning() {
        #expect(!ForegroundProcess.isSessionRunning(inGroup: 0))
        #expect(!ForegroundProcess.isSessionRunning(inGroup: 99_999_999))
    }
}
