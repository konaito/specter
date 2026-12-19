import Foundation

struct AgentProgramStatusEntry: Equatable {
    enum State: String, Equatable {
        case idle, working, done, blocked, error
    }

    enum Kind: String, Equatable {
        case none, permission, question, auth
    }

    var id: String
    var depth: Int
    var placeholder: Bool = false
    var chosen: Bool = false
    var state: State
    var kind: Kind = .none
    var progress: UInt8?
    var app: String?
    var title: String?
    var msg: String?
}

struct AgentStatusFile: Equatable {
    enum Lifecycle: String { case alive, ended, unknown }
    enum Tracking: String { case complete, incomplete, unknown }
    enum Background: String { case running, none, unknown }
    enum CloseCheck: String { case none, checking, ok, ng, error, unknown }
    enum Attention: String { case required, notRequired = "not_required", unknown }
    enum Main: String { case running, idle, unknown }

    enum ParseError: Error, Equatable {
        case notJSON
        case notObject
        case unsupportedSchema
        case missing(String)
    }

    var source: String
    var sessionId: String
    var pid: Int32
    var procStart: Int64
    var tty: String
    var seq: Int64?
    var updatedAt: Double
    var turnId: String?
    var lifecycle: Lifecycle = .unknown
    var interrupted: Bool?
    var subagentsActive: [String]?
    var subagentsTracking: Tracking = .unknown
    var background: Background = .unknown
    var backgroundCount: Int64?
    var closeCheck: CloseCheck = .unknown
    var closeCheckTurnId: String?
    var closeCheckShort: String?
    var closeCheckUpdatedAt: Double?
    var attention: Attention = .unknown
    var attentionReason: String?
    var main: Main = .unknown
    var mainTurnId: String?
    var mainUpdatedAt: Double?

    static let supportedSchema: Int64 = 1

    static func parse(_ data: Data) -> Result<AgentStatusFile, ParseError> {
        guard let json = try? JSONSerialization.jsonObject(with: data) else { return .failure(.notJSON) }
        guard let obj = json as? [String: Any] else { return .failure(.notObject) }
        let r = Reader(obj)

        guard let schema = r.int("schema") else { return .failure(.missing("schema")) }
        guard schema == supportedSchema else { return .failure(.unsupportedSchema) }
        guard let source = r.string("source"), !source.isEmpty else { return .failure(.missing("source")) }
        guard let sessionId = r.string("sessionId"), !sessionId.isEmpty else { return .failure(.missing("sessionId")) }
        guard let pid64 = r.int("pid"), pid64 > 0, let pid = Int32(exactly: pid64) else { return .failure(.missing("pid")) }
        guard let procStart = r.int("procStart"), procStart > 0 else { return .failure(.missing("procStart")) }
        guard let tty = r.string("tty"), tty.hasPrefix("/dev/"), tty.count > 5 else { return .failure(.missing("tty")) }
        guard let updatedAt = r.double("updatedAt") else { return .failure(.missing("updatedAt")) }

        var file = AgentStatusFile(
            source: source,
            sessionId: sessionId,
            pid: pid,
            procStart: procStart,
            tty: tty,
            updatedAt: updatedAt)
        file.seq = r.int("seq")
        file.turnId = r.string("turnId").flatMap { $0.isEmpty ? nil : $0 }
        file.lifecycle = r.enumValue("lifecycle") ?? .unknown
        file.interrupted = r.bool("interrupted")

        if let sub = r.object("subagents") {
            file.subagentsActive = sub.stringArray("active")
            file.subagentsTracking = sub.enumValue("tracking") ?? .unknown
        }
        if let bg = r.object("background") {
            file.background = bg.enumValue("state") ?? .unknown
            file.backgroundCount = bg.int("count")
        }
        if let cc = r.object("closeCheck") {
            file.closeCheck = cc.enumValue("state") ?? .unknown
            file.closeCheckTurnId = cc.string("turnId").flatMap { $0.isEmpty ? nil : $0 }
            file.closeCheckShort = cc.string("short").flatMap { $0.isEmpty ? nil : $0 }
            file.closeCheckUpdatedAt = cc.double("updatedAt")
        }
        if let at = r.object("attention") {
            file.attention = at.enumValue("state") ?? .unknown
            file.attentionReason = at.string("reason")
        }
        if let main = r.object("main") {
            file.main = main.enumValue("state") ?? .unknown
            file.mainTurnId = main.string("turnId").flatMap { $0.isEmpty ? nil : $0 }
            file.mainUpdatedAt = main.double("updatedAt")
        }
        return .success(file)
    }

    static func normalizeTTY(_ tty: String) -> String {
        tty.hasPrefix("/dev/") ? tty : "/dev/" + tty
    }
}

struct AgentProcessSnapshot: Equatable {
    var startSeconds: Int64

    var ttyDevice: Int32?

    var zombie: Bool = false
}

enum AgentStatusMatch: Equatable {
    case matched
    case ended
    case processGone
    case startMismatch
    case ttyUnknown
    case ttyMismatch
}

extension AgentStatusFile {
    func verify(process: AgentProcessSnapshot?, fileTTYDevice: Int32?) -> AgentStatusMatch {
        if lifecycle == .ended { return .ended }
        guard let process, !process.zombie else { return .processGone }
        guard process.startSeconds == procStart else { return .startMismatch }
        guard let fileTTYDevice, let ttyDevice = process.ttyDevice else { return .ttyUnknown }
        guard ttyDevice == fileTTYDevice else { return .ttyMismatch }
        return .matched
    }
}

private struct Reader {
    let obj: [String: Any]

    init(_ obj: [String: Any]) {
        self.obj = obj
    }

    func string(_ key: String) -> String? {
        obj[key] as? String
    }

    func number(_ key: String) -> NSNumber? {
        guard let n = obj[key] as? NSNumber else { return nil }
        guard CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        return n
    }

    func int(_ key: String) -> Int64? {
        guard let n = number(key) else { return nil }
        let d = n.doubleValue
        guard d.isFinite, d == d.rounded(.towardZero), abs(d) < 9.0e15 else { return nil }
        return Int64(d)
    }

    func double(_ key: String) -> Double? {
        guard let d = number(key)?.doubleValue, d.isFinite else { return nil }
        return d
    }

    func bool(_ key: String) -> Bool? {
        guard let n = obj[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
        return n.boolValue
    }

    func object(_ key: String) -> Reader? {
        (obj[key] as? [String: Any]).map(Reader.init)
    }

    func stringArray(_ key: String) -> [String]? {
        guard let array = obj[key] as? [Any] else { return nil }
        let strings = array.compactMap { $0 as? String }
        return strings.count == array.count ? strings : nil
    }

    func enumValue<E: RawRepresentable>(_ key: String) -> E? where E.RawValue == String {
        string(key).flatMap(E.init(rawValue:))
    }
}
