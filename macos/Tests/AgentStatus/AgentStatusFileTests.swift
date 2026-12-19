import Foundation
import Testing
@testable import Ghostty

struct AgentStatusFileTests {
    static let valid = """
    {
      "schema": 1,
      "source": "claude-code",
      "sessionId": "0b7c",
      "pid": 12345,
      "procStart": 1797600000,
      "tty": "/dev/ttys012",
      "seq": 17,
      "updatedAt": 1797600123.4,
      "turnId": "p-2",
      "lifecycle": "alive",
      "interrupted": false,
      "subagents": { "active": ["a1"], "tracking": "complete" },
      "background": { "state": "running", "count": 2 },
      "closeCheck": { "state": "ok", "turnId": "p-2", "short": "clean", "updatedAt": 1797600120.0 },
      "attention": { "state": "not_required", "reason": null, "agentId": null },
      "main": { "state": "idle", "turnId": "p-2", "updatedAt": 1797600110.5 },
      "futureKey": { "nested": [1, 2, 3] }
    }
    """

    static func parse(_ text: String) -> Result<AgentStatusFile, AgentStatusFile.ParseError> {
        AgentStatusFile.parse(Data(text.utf8))
    }

    static func replacing(_ old: String, with new: String) -> String {
        valid.replacingOccurrences(of: old, with: new)
    }

    @Test func parsesEverySchemaOneKey() throws {
        let f = try Self.parse(Self.valid).get()
        #expect(f.source == "claude-code")
        #expect(f.sessionId == "0b7c")
        #expect(f.pid == 12345)
        #expect(f.procStart == 1_797_600_000)
        #expect(f.tty == "/dev/ttys012")
        #expect(f.seq == 17)
        #expect(f.updatedAt == 1_797_600_123.4)
        #expect(f.turnId == "p-2")
        #expect(f.lifecycle == .alive)
        #expect(f.interrupted == false)
        #expect(f.subagentsActive == ["a1"])
        #expect(f.subagentsTracking == .complete)
        #expect(f.background == .running)
        #expect(f.backgroundCount == 2)
        #expect(f.closeCheck == .ok)
        #expect(f.closeCheckTurnId == "p-2")
        #expect(f.closeCheckShort == "clean")
        #expect(f.closeCheckUpdatedAt == 1_797_600_120.0)
        #expect(f.attention == .notRequired)
        #expect(f.attentionReason == nil)
        #expect(f.main == .idle)
        #expect(f.mainTurnId == "p-2")
        #expect(f.mainUpdatedAt == 1_797_600_110.5)
    }

    @Test func brokenJSONIsRejected() {
        #expect(Self.parse("{\"schema\": 1, ") == .failure(.notJSON))
        #expect(Self.parse("") == .failure(.notJSON))
        #expect(Self.parse("[1, 2]") == .failure(.notObject))
    }

    @Test func otherSchemasAreRejected() {
        #expect(Self.parse(Self.replacing("\"schema\": 1", with: "\"schema\": 2")) == .failure(.unsupportedSchema))
        #expect(Self.parse(Self.replacing("\"schema\": 1", with: "\"schema\": 0")) == .failure(.unsupportedSchema))
        #expect(Self.parse(Self.replacing("\"schema\": 1", with: "\"schema\": \"1\"")) == .failure(.missing("schema")))
    }

    @Test(arguments: [
        ("\"pid\": 12345", "\"pid\": 0", "pid"),
        ("\"pid\": 12345", "\"pid\": -3", "pid"),
        ("\"pid\": 12345", "\"pid\": 1.5", "pid"),
        ("\"pid\": 12345", "\"pid\": true", "pid"),
        ("\"pid\": 12345", "\"pid\": 99999999999", "pid"),
        ("\"pid\": 12345", "\"pidx\": 12345", "pid"),
        ("\"procStart\": 1797600000", "\"procStart\": \"x\"", "procStart"),
        ("\"tty\": \"/dev/ttys012\"", "\"tty\": \"ttys012\"", "tty"),
        ("\"tty\": \"/dev/ttys012\"", "\"tty\": null", "tty"),
        ("\"updatedAt\": 1797600123.4", "\"updatedAt\": \"now\"", "updatedAt"),
        ("\"source\": \"claude-code\"", "\"source\": \"\"", "source"),
        ("\"sessionId\": \"0b7c\"", "\"sessionId\": 7", "sessionId"),
    ])
    func identityKeysMustBeWellFormed(_ edit: (String, String, String)) {
        #expect(Self.parse(Self.replacing(edit.0, with: edit.1)) == .failure(.missing(edit.2)))
    }

    @Test func stateKeysAreReadLeniently() throws {
        let text = """
        { "schema": 1, "source": "x", "sessionId": "s", "pid": 7, "procStart": 100,
          "tty": "/dev/ttys001", "updatedAt": 5,
          "lifecycle": "zombie", "interrupted": "no",
          "subagents": { "active": ["a", 3], "tracking": "maybe" },
          "background": "running",
          "closeCheck": { "state": "great" },
          "attention": { "state": "required", "reason": "other" },
          "main": { "state": "thinking" } }
        """
        let f = try Self.parse(text).get()
        #expect(f.turnId == nil)
        #expect(f.lifecycle == .unknown)
        #expect(f.interrupted == nil)
        #expect(f.subagentsActive == nil)
        #expect(f.subagentsTracking == .unknown)
        #expect(f.background == .unknown)
        #expect(f.closeCheck == .unknown)
        #expect(f.attention == .required)
        #expect(f.attentionReason == "other")
        #expect(f.main == .unknown)
    }

    @Test func aMinimalFileCanNeverBeGreen() throws {
        let text = """
        { "schema": 1, "source": "x", "sessionId": "s", "pid": 7, "procStart": 100,
          "tty": "/dev/ttys001", "updatedAt": 5 }
        """
        let f = try Self.parse(text).get()
        let input = AgentIndicatorInput(
            records: [AgentProgramStatusEntry(id: "", depth: 0, state: .done)],
            rootActiveSince: 1,
            file: f)
        #expect(!AgentIndicatorRules.closeBlockers(input).isEmpty)
        #expect(AgentIndicatorRules.decide(input)?.phase != .closeOK)
    }

    static func file() -> AgentStatusFile {
        try! parse(valid).get()
    }

    @Test func verifyNeedsALiveProcessStartedAtProcStartOnTheFileTTY() {
        let f = Self.file()
        let alive = AgentProcessSnapshot(startSeconds: 1_797_600_000, ttyDevice: 0x1000_000c)
        #expect(f.verify(process: alive, fileTTYDevice: 0x1000_000c) == .matched)
        #expect(f.verify(process: nil, fileTTYDevice: 0x1000_000c) == .processGone)

        var zombie = alive
        zombie.zombie = true
        #expect(f.verify(process: zombie, fileTTYDevice: 0x1000_000c) == .processGone)

        var reused = alive
        reused.startSeconds = 1_797_600_001
        #expect(f.verify(process: reused, fileTTYDevice: 0x1000_000c) == .startMismatch)

        #expect(f.verify(process: alive, fileTTYDevice: 0x1000_000d) == .ttyMismatch)
        #expect(f.verify(process: alive, fileTTYDevice: nil) == .ttyUnknown)

        var noTTY = alive
        noTTY.ttyDevice = nil
        #expect(f.verify(process: noTTY, fileTTYDevice: 0x1000_000c) == .ttyUnknown)

        var ended = f
        ended.lifecycle = .ended
        #expect(ended.verify(process: alive, fileTTYDevice: 0x1000_000c) == .ended)
    }

    @Test func ttyPathsAreComparedWithTheDevPrefix() {
        #expect(AgentStatusFile.normalizeTTY("ttys012") == "/dev/ttys012")
        #expect(AgentStatusFile.normalizeTTY("/dev/ttys012") == "/dev/ttys012")
    }
}
