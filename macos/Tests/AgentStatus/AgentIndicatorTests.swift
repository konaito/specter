import Foundation
import Testing
@testable import Ghostty

struct AgentIndicatorTests {
    static let turn = "prompt-2"

    static func file(_ edit: (inout AgentStatusFile) -> Void = { _ in }) -> AgentStatusFile {
        var f = AgentStatusFile(
            source: "claude-code",
            sessionId: "s1",
            pid: 4242,
            procStart: 1_797_600_000,
            tty: "/dev/ttys012",
            updatedAt: 1_797_600_200)
        f.seq = 9
        f.turnId = turn
        f.lifecycle = .alive
        f.interrupted = false
        f.subagentsActive = []
        f.subagentsTracking = .complete
        f.background = .none
        f.backgroundCount = 0
        f.closeCheck = .ok
        f.closeCheckTurnId = turn
        f.closeCheckUpdatedAt = 1_797_600_230
        f.attention = .notRequired
        f.main = .idle
        f.mainTurnId = turn
        f.mainUpdatedAt = 1_797_600_200
        edit(&f)
        return f
    }

    static func root(_ state: AgentProgramStatusEntry.State, kind: AgentProgramStatusEntry.Kind = .none) -> AgentProgramStatusEntry {
        AgentProgramStatusEntry(id: "", depth: 0, state: state, kind: kind, app: "claude-code")
    }

    static func child(_ id: String) -> AgentProgramStatusEntry {
        AgentProgramStatusEntry(id: id, depth: 1, state: .working, app: "claude-code")
    }

    static func green() -> AgentIndicatorInput {
        AgentIndicatorInput(records: [root(.done)], rootActiveSince: 1_797_600_100, rootRestingSince: 1_797_600_201, file: file())
    }

    @Test func greenWhenEveryConditionHolds() {
        #expect(AgentIndicatorRules.closeBlockers(Self.green()).isEmpty)
        #expect(AgentIndicatorRules.decide(Self.green())?.phase == .closeOK)
        #expect(AgentIndicatorRules.decide(Self.green())?.tint == .green)
        #expect(AgentIndicatorRules.decide(Self.green())?.motion == .steady)
    }

    @Test func idleRootIsAlsoResting() {
        var input = Self.green()
        input.records = [Self.root(.idle)]
        #expect(AgentIndicatorRules.decide(input)?.phase == .closeOK)
    }

    static let breakers: [(String, (inout AgentIndicatorInput) -> Void)] = [
        ("no root record", { $0.records = [] }),
        ("only a placeholder root", { $0.records = [AgentProgramStatusEntry(id: "", depth: 0, placeholder: true, state: .idle), child("a")] }),
        ("root working", { $0.records = [root(.working)] }),
        ("root blocked", { $0.records = [root(.blocked, kind: .permission)] }),
        ("root error", { $0.records = [root(.error)] }),
        ("no state file", { $0.file = nil }),
        ("stale state file", { $0.rootActiveSince = 1_797_600_300 }),
        ("main.updatedAt missing", { $0.file?.mainUpdatedAt = nil }),
        ("only the file updatedAt is newer than the root activity", {
            $0.rootActiveSince = 1_797_600_300
            $0.file?.updatedAt = 1_797_600_400
        }),
        ("state file written at the same moment", { $0.rootActiveSince = 1_797_600_200 }),
        ("close-check none", { $0.file?.closeCheck = .none }),
        ("close-check checking", { $0.file?.closeCheck = .checking }),
        ("close-check ng", { $0.file?.closeCheck = .ng }),
        ("close-check error", { $0.file?.closeCheck = .error }),
        ("close-check unknown", { $0.file?.closeCheck = .unknown }),
        ("close-check for another turn", { $0.file?.closeCheckTurnId = "prompt-1" }),
        ("close-check without a turn", { $0.file?.closeCheckTurnId = nil }),
        ("close-check written before the root rested", { $0.rootRestingSince = 1_797_600_240 }),
        ("close-check written at the moment the root rested", { $0.rootRestingSince = 1_797_600_230 }),
        ("close-check updatedAt missing", { $0.file?.closeCheckUpdatedAt = nil }),
        ("root rest never seen", { $0.rootRestingSince = nil }),
        ("no turnId", { $0.file?.turnId = nil }),
        ("a subagent is active", { $0.file?.subagentsActive = ["agent-1"] }),
        ("subagent list missing", { $0.file?.subagentsActive = nil }),
        ("subagent tracking incomplete", { $0.file?.subagentsTracking = .incomplete }),
        ("subagent tracking unknown", { $0.file?.subagentsTracking = .unknown }),
        ("background running", { $0.file?.background = .running }),
        ("background unknown", { $0.file?.background = .unknown }),
        ("attention required", { $0.file?.attention = .required }),
        ("lifecycle unknown", { $0.file?.lifecycle = .unknown }),
        ("lifecycle ended", { $0.file?.lifecycle = .ended }),
        ("main running", { $0.file?.main = .running }),
        ("main unknown", { $0.file?.main = .unknown }),
        ("main for another turn", { $0.file?.mainTurnId = "prompt-1" }),
        ("interrupted", { $0.file?.interrupted = true }),
        ("interrupted missing", { $0.file?.interrupted = nil }),
    ]

    @Test(arguments: breakers.indices)
    func anyMissingConditionKeepsGreenOff(_ index: Int) {
        let (name, breaker) = Self.breakers[index]
        var input = Self.green()
        breaker(&input)
        #expect(!AgentIndicatorRules.closeBlockers(input).isEmpty, "\(name)")
        #expect(AgentIndicatorRules.decide(input)?.phase != .closeOK, "\(name)")
    }

    @Test func blockedRootIsYellowEvenWithBackgroundWork() {
        var input = Self.green()
        input.records = [Self.root(.blocked, kind: .question), Self.child("b1")]
        input.file?.background = .running
        input.file?.subagentsActive = ["a1"]
        input.file?.closeCheck = .ng
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .attention)
        #expect(indicator?.tint == .yellow)
        #expect(indicator?.motion == .steady)
        #expect(AgentIndicatorRules.label(indicator, input: input) == "入力待ち（質問）")
    }

    @Test func blockedRootIsYellowWithoutAStateFile() {
        let input = AgentIndicatorInput(records: [Self.root(.blocked, kind: .permission)])
        #expect(AgentIndicatorRules.decide(input)?.phase == .attention)
    }

    @Test func fileAttentionIsIgnoredWhenThe7501RootExists() {
        var input = Self.green()
        input.records = [Self.root(.working)]
        input.rootActiveSince = 1_797_600_100
        input.file?.attention = .required
        #expect(AgentIndicatorRules.decide(input)?.phase != .attention)
    }

    @Test func fileAttentionIsYellowWithoutA7501Root() {
        var input = Self.green()
        input.records = []
        input.rootActiveSince = nil
        input.file?.attention = .required
        input.file?.attentionReason = "question"
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .attention)
        #expect(AgentIndicatorRules.label(indicator, input: input) == "入力待ち（question）")
    }

    @Test func staleFileAttentionIsIgnored() {
        var input = Self.green()
        input.records = []
        input.file?.attention = .required
        input.rootActiveSince = nil
        input.file?.mainUpdatedAt = 10
        input.rootActiveSince = 20
        #expect(AgentIndicatorRules.decide(input)?.phase != .attention)
    }

    @Test func aLateCloseCheckDoesNotRefreshAnOldMainState() {
        var input = Self.green()
        input.records = [Self.root(.working), Self.child("bg1")]
        input.rootActiveSince = 1_797_600_300
        input.file?.background = .running
        input.file?.updatedAt = 1_797_600_400
        input.file?.mainUpdatedAt = 1_797_600_200
        #expect(AgentIndicatorRules.decide(input)?.phase == .runningUnknown)

        input.records = [Self.root(.done)]
        input.file?.background = .none
        #expect(AgentIndicatorRules.decide(input)?.phase == .unknown)
        #expect(AgentIndicatorRules.decide(input)?.tint != .green)

        input.file?.mainUpdatedAt = 1_797_600_350
        #expect(AgentIndicatorRules.decide(input)?.phase == .closeOK)
    }

    @Test func workingRootWithMainRunningIsBlue() {
        var input = Self.green()
        input.records = [Self.root(.working)]
        input.file?.main = .running
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .mainRunning)
        #expect(indicator?.tint == .blue)
        #expect(indicator?.motion == .bounce)
    }

    @Test func workingRootWithoutMainIsBlueUnknown() {
        var input = Self.green()
        input.records = [Self.root(.working), Self.child("bg1")]
        input.file?.main = .unknown
        input.file?.background = .running
        #expect(AgentIndicatorRules.decide(input)?.phase == .runningUnknown)
        #expect(AgentIndicatorRules.decide(input)?.tint == .blue)

        input.file = nil
        #expect(AgentIndicatorRules.decide(input)?.phase == .runningUnknown)
    }

    @Test func purpleNeedsEveryCondition() {
        var input = Self.green()
        input.records = [Self.root(.working), Self.child("bg1")]
        input.file?.background = .running
        #expect(AgentIndicatorRules.decide(input)?.phase == .backgroundOnly)
        #expect(AgentIndicatorRules.decide(input)?.tint == .purple)
        #expect(AgentIndicatorRules.decide(input)?.motion == .bounce)

        var subagent = Self.green()
        subagent.records = [Self.root(.working)]
        subagent.file?.subagentsActive = ["a1"]
        #expect(AgentIndicatorRules.decide(subagent)?.phase == .backgroundOnly)

        var stale = input
        stale.rootActiveSince = 1_797_600_300
        #expect(AgentIndicatorRules.decide(stale)?.phase == .runningUnknown)

        var otherTurn = input
        otherTurn.file?.mainTurnId = "prompt-1"
        #expect(AgentIndicatorRules.decide(otherTurn)?.phase == .runningUnknown)

        var nothingInBackground = input
        nothingInBackground.file?.background = .none
        #expect(AgentIndicatorRules.decide(nothingInBackground)?.phase == .runningUnknown)
    }

    @Test func withoutA7501RootTheFileCanStillShowBlueAndPurple() {
        var input = Self.green()
        input.records = []
        input.rootActiveSince = nil
        input.file?.main = .running
        #expect(AgentIndicatorRules.decide(input)?.phase == .mainRunning)

        input.file?.main = .idle
        input.file?.background = .running
        #expect(AgentIndicatorRules.decide(input)?.phase == .backgroundOnly)
    }

    @Test func withoutA7501RootCloseCheckOkIsNotGreen() {
        var input = Self.green()
        input.records = []
        input.rootActiveSince = nil
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .unknown)
        #expect(indicator?.reasons.contains(CloseBlocker.noRootRecord.text) == true)
    }

    @Test func closeCheckCheckingIsGrayBounce() {
        var input = Self.green()
        input.file?.closeCheck = .checking
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .closeChecking)
        #expect(indicator?.tint == .gray)
        #expect(indicator?.motion == .bounce)
    }

    @Test func closeCheckOfAnotherTurnIsIgnored() {
        for state in [AgentStatusFile.CloseCheck.checking, .ok, .ng, .error] {
            var input = Self.green()
            input.file?.closeCheck = state
            input.file?.closeCheckTurnId = "prompt-1"
            #expect(AgentIndicatorRules.decide(input) == nil, "\(state)")
        }
    }

    @Test func closeCheckNgIsRed() {
        var input = Self.green()
        input.file?.closeCheck = .ng
        input.file?.closeCheckShort = "未コミットの変更"
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .closeNG)
        #expect(indicator?.tint == .red)
        #expect(AgentIndicatorRules.details(input, indicator: indicator).contains("close-check: ng（この依頼） 未コミットの変更"))
    }

    @Test func interruptedAndErrorsAreGraySteady() {
        var interrupted = Self.green()
        interrupted.records = [Self.root(.idle)]
        interrupted.file?.interrupted = true
        #expect(AgentIndicatorRules.decide(interrupted)?.phase == .unknown)
        #expect(AgentIndicatorRules.decide(interrupted)?.tint == .gray)
        #expect(AgentIndicatorRules.decide(interrupted)?.motion == .steady)

        var rootError = Self.green()
        rootError.records = [Self.root(.error)]
        #expect(AgentIndicatorRules.decide(rootError)?.phase == .unknown)

        var closeCheckError = Self.green()
        closeCheckError.file?.closeCheck = .error
        #expect(AgentIndicatorRules.decide(closeCheckError)?.phase == .unknown)

        var stale = Self.green()
        stale.rootActiveSince = 1_797_600_300
        #expect(AgentIndicatorRules.decide(stale)?.phase == .unknown)
        #expect(AgentIndicatorRules.decide(stale)?.reasons == [CloseBlocker.staleStateFile.text])
    }

    @Test func okWithAnUnconfirmedConditionIsGrayWithReasons() {
        var input = Self.green()
        input.file?.subagentsTracking = .incomplete
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .unknown)
        #expect(indicator?.reasons == [CloseBlocker.subagentTracking(.incomplete).text])
    }

    @Test func plainIdleShowsNothing() {
        #expect(AgentIndicatorRules.decide(AgentIndicatorInput()) == nil)
        #expect(AgentIndicatorRules.decide(AgentIndicatorInput(records: [Self.root(.done)])) == nil)
        #expect(AgentIndicatorRules.decide(AgentIndicatorInput(records: [Self.root(.idle)])) == nil)

        var noCloseCheck = Self.green()
        noCloseCheck.file?.closeCheck = .none
        noCloseCheck.file?.closeCheckTurnId = nil
        #expect(AgentIndicatorRules.decide(noCloseCheck) == nil)
    }

    @Test func priorityOrder() {
        var input = Self.green()
        input.records = [Self.root(.working)]
        input.file?.main = .running
        input.file?.closeCheck = .checking
        input.file?.interrupted = true
        #expect(AgentIndicatorRules.decide(input)?.phase == .mainRunning)

        input.records = [Self.root(.done)]
        #expect(AgentIndicatorRules.decide(input)?.phase == .closeChecking)

        input.file?.closeCheck = .ng
        #expect(AgentIndicatorRules.decide(input)?.phase == .unknown)

        input.file?.interrupted = false
        #expect(AgentIndicatorRules.decide(input)?.phase == .closeNG)
    }

    @Test func rootActiveSinceMovesOnlyOnTransitionsIntoWorkOrWaiting() {
        let next = AgentIndicatorRules.nextRootActiveSince
        #expect(next(nil, .idle, nil, 10) == nil)
        #expect(next(.idle, .working, nil, 10) == 10)
        #expect(next(.working, .working, 10, 20) == 10)
        #expect(next(.working, .blocked, 10, 20) == 20)
        #expect(next(.blocked, .working, 20, 30) == 30)
        #expect(next(.working, .done, 30, 40) == 30)
        #expect(next(.done, .done, 30, 50) == 30)
        #expect(next(.done, nil, 30, 60) == nil)
        #expect(next(nil, .working, nil, 70) == 70)
    }

    @Test func rootRestingSinceMovesOnlyOnTransitionsOutOfWorkOrWaiting() {
        let next = AgentIndicatorRules.nextRootRestingSince
        #expect(next(nil, .idle, nil, 10) == nil)
        #expect(next(nil, .done, nil, 10) == nil)
        #expect(next(.idle, .working, nil, 10) == nil)
        #expect(next(.working, .done, nil, 20) == 20)
        #expect(next(.done, .done, 20, 30) == 20)
        #expect(next(.done, .idle, 20, 30) == 20)
        #expect(next(.working, .blocked, 20, 40) == 20)
        #expect(next(.blocked, .idle, 20, 50) == 50)
        #expect(next(.working, .error, 50, 60) == 50)
        #expect(next(.done, nil, 50, 70) == nil)
        #expect(next(nil, .working, nil, 80) == nil)
    }

    static func dPathFile(turn: String, mainUpdatedAt: Double, closeCheckUpdatedAt: Double) -> AgentStatusFile {
        file {
            $0.turnId = turn
            $0.closeCheckTurnId = turn
            $0.mainTurnId = turn
            $0.mainUpdatedAt = mainUpdatedAt
            $0.closeCheckUpdatedAt = closeCheckUpdatedAt
            $0.updatedAt = closeCheckUpdatedAt
        }
    }

    @Test func okOfTheTurnBeforeAQueuedTurnWithoutUserPromptSubmitIsNotGreen() {
        var input = AgentIndicatorInput()
        input.update(records: [Self.root(.working)], now: 1_797_628_739.319)
        input.file = Self.dPathFile(turn: "1d6e6612", mainUpdatedAt: 1_797_628_751.894, closeCheckUpdatedAt: 1_797_628_755.069)
        #expect(AgentIndicatorRules.decide(input)?.phase == .runningUnknown)

        input.update(records: [Self.root(.done)], now: 1_797_628_759.778)
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase != .closeOK)
        #expect(indicator?.reasons == [CloseBlocker.closeCheckBeforeRootRest.text])

        input.file = Self.dPathFile(turn: "d8f46c3f", mainUpdatedAt: 1_797_628_759.746, closeCheckUpdatedAt: 1_797_628_763.0)
        #expect(AgentIndicatorRules.decide(input)?.phase == .closeOK)
    }

    @Test func greenDoesNotComeBackAfterCompactUntilTheNextCheck() {
        var input = Self.green()
        #expect(AgentIndicatorRules.decide(input)?.phase == .closeOK)

        input.update(records: [Self.root(.working)], now: 1_797_600_300)
        input.file?.main = .running
        input.file?.mainUpdatedAt = 1_797_600_300.05
        #expect(AgentIndicatorRules.decide(input)?.phase == .mainRunning)

        input.file?.main = .idle
        input.file?.mainUpdatedAt = 1_797_600_340
        input.update(records: [Self.root(.done)], now: 1_797_600_341)
        let indicator = AgentIndicatorRules.decide(input)
        #expect(indicator?.phase == .unknown)
        #expect(indicator?.reasons == [CloseBlocker.closeCheckBeforeRootRest.text])
    }

    @Test func unansweredPromptAfterAMissedUserPromptSubmitIsNotGreen() {
        var input = Self.green()
        input.records = [Self.root(.working)]
        input.rootActiveSince = AgentIndicatorRules.nextRootActiveSince(
            previous: .done, current: .working, previousSince: 1_797_600_100, now: 1_797_600_500)
        input.records = [Self.root(.done)]
        #expect(AgentIndicatorRules.decide(input)?.phase != .closeOK)
    }

    @Test func onlyAttentionSkipsTheSettleDelay() {
        #expect(AgentIndicatorRules.appliesImmediately(AgentIndicator(phase: .attention)))
        for phase in [AgentIndicator.Phase.mainRunning, .backgroundOnly, .runningUnknown, .closeChecking, .unknown, .closeOK, .closeNG] {
            #expect(!AgentIndicatorRules.appliesImmediately(AgentIndicator(phase: phase)))
        }
        #expect(!AgentIndicatorRules.appliesImmediately(nil))
    }

    @Test func detailsNameTheWaitingReasonAndCounts() {
        var input = Self.green()
        input.records = [
            AgentProgramStatusEntry(id: "", depth: 0, state: .blocked, kind: .permission, msg: "Bash: touch c.txt"),
            Self.child("a1"),
        ]
        input.file?.subagentsActive = ["a1"]
        input.file?.background = .running
        input.file?.backgroundCount = 2
        let lines = AgentIndicatorRules.details(input, indicator: AgentIndicatorRules.decide(input))
        #expect(lines.first == "状態: 入力待ち（許可）")
        #expect(lines.contains("7501: blocked（子の記録 1 件）"))
        #expect(lines.contains("待ち: Bash: touch c.txt"))
        #expect(lines.contains("サブエージェント: 1（追跡 complete）"))
        #expect(lines.contains("背面の処理: running 2 件"))
        #expect(lines.contains("（背面の件数には、アイドルのチームメイトも入る）"))
    }
}
