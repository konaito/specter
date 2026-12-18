import Foundation

struct AgentIndicator: Equatable {
    enum Phase: String, Equatable {
        case attention
        case mainRunning
        case backgroundOnly
        case runningUnknown
        case closeChecking
        case unknown
        case closeOK
        case closeNG
    }

    enum Tint: String, Equatable {
        case blue, purple, yellow, gray, green, red
    }

    enum Motion: String, Equatable {
        case bounce, steady
    }

    var phase: Phase
    var reasons: [String] = []

    var tint: Tint {
        switch phase {
        case .attention: return .yellow
        case .mainRunning, .runningUnknown: return .blue
        case .backgroundOnly: return .purple
        case .closeChecking, .unknown: return .gray
        case .closeOK: return .green
        case .closeNG: return .red
        }
    }

    var motion: Motion {
        switch phase {
        case .mainRunning, .runningUnknown, .backgroundOnly, .closeChecking: return .bounce
        case .attention, .unknown, .closeOK, .closeNG: return .steady
        }
    }
}

struct AgentIndicatorInput: Equatable {
    var records: [AgentProgramStatusEntry] = []

    var rootActiveSince: Double?

    var rootRestingSince: Double?

    var file: AgentStatusFile?

    var root: AgentProgramStatusEntry? {
        records.first { $0.depth == 0 && !$0.placeholder }
    }

    var childRecords: [AgentProgramStatusEntry] {
        records.filter { $0.depth > 0 && !$0.placeholder }
    }

    mutating func update(records: [AgentProgramStatusEntry], now: Double) {
        let previous = root?.state
        self.records = records
        let current = root?.state
        rootActiveSince = AgentIndicatorRules.nextRootActiveSince(
            previous: previous, current: current, previousSince: rootActiveSince, now: now)
        rootRestingSince = AgentIndicatorRules.nextRootRestingSince(
            previous: previous, current: current, previousSince: rootRestingSince, now: now)
    }
}

enum CloseBlocker: Equatable {
    case noRootRecord
    case rootNotResting(AgentProgramStatusEntry.State)
    case noStateFile
    case staleStateFile
    case closeCheckNotOK(AgentStatusFile.CloseCheck)
    case closeCheckForOtherTurn
    case closeCheckBeforeRootRest
    case noTurn
    case subagentsActive(Int)
    case subagentsUnknown
    case subagentTracking(AgentStatusFile.Tracking)
    case background(AgentStatusFile.Background)
    case attentionRequired
    case lifecycle(AgentStatusFile.Lifecycle)
    case mainNotIdle(AgentStatusFile.Main)
    case mainForOtherTurn
    case interrupted
    case interruptedUnknown

    var text: String {
        switch self {
        case .noRootRecord: return "7501 の根の記録が無い"
        case .rootNotResting(let s): return "7501 の根が \(s.rawValue)"
        case .noStateFile: return "状態ファイルが無い"
        case .staleStateFile: return "状態ファイルが古い"
        case .closeCheckNotOK(let s): return "close-check が \(s.rawValue)"
        case .closeCheckForOtherTurn: return "close-check が前の依頼のもの"
        case .closeCheckBeforeRootRest: return "close-check の結果が、7501 の根が休みに移るより前のもの"
        case .noTurn: return "turnId が無い"
        case .subagentsActive(let n): return "サブエージェントが \(n) 体動いている"
        case .subagentsUnknown: return "サブエージェントの一覧が無い"
        case .subagentTracking(let t): return "サブエージェントの追跡が \(t.rawValue)"
        case .background(let b): return "背面の処理が \(b.rawValue)"
        case .attentionRequired: return "入力待ちが残っている"
        case .lifecycle(let l): return "lifecycle が \(l.rawValue)"
        case .mainNotIdle(let m): return "メインが \(m.rawValue)"
        case .mainForOtherTurn: return "メインの記録が前の依頼のもの"
        case .interrupted: return "中断された"
        case .interruptedUnknown: return "中断したかが分からない"
        }
    }
}

enum AgentIndicatorRules {
    static let settleDelay: TimeInterval = 0.3

    static func isFresh(_ file: AgentStatusFile, rootActiveSince: Double?) -> Bool {
        guard let mainUpdatedAt = file.mainUpdatedAt else { return false }
        guard let rootActiveSince else { return true }
        return mainUpdatedAt > rootActiveSince
    }

    static func closeCheckFollowsRootRest(_ file: AgentStatusFile, rootRestingSince: Double?) -> Bool {
        guard let closeCheckUpdatedAt = file.closeCheckUpdatedAt, let rootRestingSince else { return false }
        return closeCheckUpdatedAt > rootRestingSince
    }

    static func nextRootActiveSince(
        previous: AgentProgramStatusEntry.State?,
        current: AgentProgramStatusEntry.State?,
        previousSince: Double?,
        now: Double
    ) -> Double? {
        guard let current else { return nil }
        let active = current == .working || current == .blocked
        if active && current != previous { return now }
        return previousSince
    }

    static func nextRootRestingSince(
        previous: AgentProgramStatusEntry.State?,
        current: AgentProgramStatusEntry.State?,
        previousSince: Double?,
        now: Double
    ) -> Double? {
        guard let current else { return nil }
        let resting = current == .idle || current == .done
        let wasActive = previous == .working || previous == .blocked
        return resting && wasActive ? now : previousSince
    }

    static func closeBlockers(_ input: AgentIndicatorInput) -> [CloseBlocker] {
        var blockers: [CloseBlocker] = []

        if let root = input.root {
            if root.state != .idle && root.state != .done {
                blockers.append(.rootNotResting(root.state))
            }
        } else {
            blockers.append(.noRootRecord)
        }

        guard let file = input.file else {
            blockers.append(.noStateFile)
            return blockers
        }
        if !isFresh(file, rootActiveSince: input.rootActiveSince) {
            blockers.append(.staleStateFile)
        }
        if file.lifecycle != .alive {
            blockers.append(.lifecycle(file.lifecycle))
        }

        if let turnId = file.turnId {
            if file.closeCheck != .ok {
                blockers.append(.closeCheckNotOK(file.closeCheck))
            } else if file.closeCheckTurnId != turnId {
                blockers.append(.closeCheckForOtherTurn)
            } else if !closeCheckFollowsRootRest(file, rootRestingSince: input.rootRestingSince) {
                blockers.append(.closeCheckBeforeRootRest)
            }
            if file.main != .idle {
                blockers.append(.mainNotIdle(file.main))
            } else if file.mainTurnId != turnId {
                blockers.append(.mainForOtherTurn)
            }
        } else {
            blockers.append(.noTurn)
        }

        switch file.subagentsActive {
        case .none: blockers.append(.subagentsUnknown)
        case .some(let active) where !active.isEmpty: blockers.append(.subagentsActive(active.count))
        default: break
        }
        if file.subagentsTracking != .complete {
            blockers.append(.subagentTracking(file.subagentsTracking))
        }
        if file.background != .none {
            blockers.append(.background(file.background))
        }
        if file.attention == .required {
            blockers.append(.attentionRequired)
        }
        switch file.interrupted {
        case .none: blockers.append(.interruptedUnknown)
        case .some(true): blockers.append(.interrupted)
        case .some(false): break
        }

        return blockers
    }

    static func decide(_ input: AgentIndicatorInput) -> AgentIndicator? {
        let root = input.root
        let file = input.file
        let fresh = file.map { isFresh($0, rootActiveSince: input.rootActiveSince) } ?? false
        let usable = fresh ? file : nil

        if root?.state == .blocked {
            return AgentIndicator(phase: .attention)
        }
        if root == nil, let f = usable, f.attention == .required {
            return AgentIndicator(phase: .attention)
        }

        if root?.state == .working || root == nil {
            if let f = usable, f.turnId != nil, f.mainTurnId == f.turnId {
                let backgroundBusy = f.background == .running || !(f.subagentsActive ?? []).isEmpty
                if f.main == .idle && backgroundBusy {
                    return AgentIndicator(phase: .backgroundOnly)
                }
                if f.main == .running {
                    return AgentIndicator(phase: .mainRunning)
                }
            }
            if root != nil {
                return AgentIndicator(phase: .runningUnknown)
            }
        }

        if let f = usable, f.turnId != nil, f.closeCheckTurnId == f.turnId, f.closeCheck == .checking {
            return AgentIndicator(phase: .closeChecking)
        }

        if root?.state == .error {
            return AgentIndicator(phase: .unknown, reasons: ["7501 の根が error"])
        }
        if usable?.interrupted == true {
            return AgentIndicator(phase: .unknown, reasons: [CloseBlocker.interrupted.text])
        }
        if root != nil, file != nil, !fresh {
            return AgentIndicator(phase: .unknown, reasons: [CloseBlocker.staleStateFile.text])
        }

        guard let f = usable, let turnId = f.turnId, f.closeCheckTurnId == turnId else { return nil }
        switch f.closeCheck {
        case .error:
            return AgentIndicator(phase: .unknown, reasons: ["close-check が error"])
        case .ng:
            return AgentIndicator(phase: .closeNG)
        case .ok:
            let blockers = closeBlockers(input)
            if blockers.isEmpty { return AgentIndicator(phase: .closeOK) }
            return AgentIndicator(phase: .unknown, reasons: blockers.map(\.text))
        case .none, .checking, .unknown:
            return nil
        }
    }

    static func appliesImmediately(_ next: AgentIndicator?) -> Bool {
        next?.phase == .attention
    }

    static func label(_ indicator: AgentIndicator?, input: AgentIndicatorInput) -> String {
        guard let indicator else { return "待機中" }
        switch indicator.phase {
        case .attention: return "入力待ち（\(attentionReason(input))）"
        case .mainRunning: return "メインが稼働中"
        case .backgroundOnly: return "背面だけが稼働中"
        case .runningUnknown: return "稼働中（メインか背面かは不明）"
        case .closeChecking: return "close-check の判定中"
        case .unknown: return "判定できない"
        case .closeOK: return "閉じてOK"
        case .closeNG: return "閉じない方がいい"
        }
    }

    static func attentionReason(_ input: AgentIndicatorInput) -> String {
        if let root = input.root, root.state == .blocked {
            switch root.kind {
            case .permission: return "許可"
            case .question: return "質問"
            case .auth: return "認証"
            case .none: return "その他"
            }
        }
        return input.file?.attentionReason ?? "その他"
    }

    static func details(_ input: AgentIndicatorInput, indicator: AgentIndicator?) -> [String] {
        var lines = ["状態: " + label(indicator, input: input)]

        if let root = input.root {
            lines.append("7501: \(root.state.rawValue)（子の記録 \(input.childRecords.count) 件）")
            if root.state == .blocked, let msg = root.msg {
                lines.append("待ち: \(msg)")
            }
        } else {
            lines.append("7501: 記録なし")
        }

        if let file = input.file {
            let fresh = isFresh(file, rootActiveSince: input.rootActiveSince)
            let subagents = file.subagentsActive.map { String($0.count) } ?? "?"
            lines.append("サブエージェント: \(subagents)（追跡 \(file.subagentsTracking.rawValue)）")
            let count = file.backgroundCount.map { " \($0) 件" } ?? ""
            lines.append("背面の処理: \(file.background.rawValue)\(count)")
            if file.background == .running {
                lines.append("（背面の件数には、アイドルのチームメイトも入る）")
            }
            let turn = file.turnId != nil && file.closeCheckTurnId == file.turnId ? "この依頼" : "前の依頼"
            var closeCheck = "close-check: \(file.closeCheck.rawValue)（\(turn)）"
            if let short = file.closeCheckShort { closeCheck += " \(short)" }
            lines.append(closeCheck)
            lines.append("メイン: \(file.main.rawValue)" + (file.interrupted == true ? "（中断）" : ""))
            lines.append("状態ファイル: \(file.source) seq \(file.seq.map(String.init) ?? "?")（\(fresh ? "新しい" : "古い")）")
        } else {
            lines.append("状態ファイル: なし")
        }

        if let indicator, indicator.phase == .unknown, !indicator.reasons.isEmpty {
            lines.append("理由: " + indicator.reasons.joined(separator: "、"))
        }
        return lines
    }
}
