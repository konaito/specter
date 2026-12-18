import Combine
import Foundation

final class AgentIndicatorModel: ObservableObject {
    @Published private(set) var shown: AgentIndicator?
    @Published private(set) var details: [String] = []

    private(set) var input = AgentIndicatorInput()
    private var ttyName: () -> String? = { nil }
    private var resolvedTTY: String?
    private var files: [String: AgentStatusFile] = [:]
    private var enabled = true
    private var candidate: AgentIndicator?
    private var settle: DispatchWorkItem?
    private var subscription: AnyCancellable?

    private var tty: String? {
        if resolvedTTY == nil {
            resolvedTTY = ttyName().map(AgentStatusFile.normalizeTTY)
        }
        return resolvedTTY
    }

    func attach(tty: @escaping () -> String?, monitor: AgentStatusMonitor) {
        ttyName = tty
        monitor.start()
        subscription = monitor.$filesByTTY
            .receive(on: DispatchQueue.main)
            .sink { [weak self] files in
                guard let self else { return }
                self.files = files
                guard self.refreshFile() else { return }
                self.recompute()
            }
    }

    private func refreshFile() -> Bool {
        let file = tty.flatMap { files[$0] }
        guard file != input.file else { return false }
        input.file = file
        return true
    }

    func setEnabled(_ enabled: Bool, tty: @escaping () -> String?, monitor: AgentStatusMonitor = .shared) {
        if enabled && subscription == nil { attach(tty: tty, monitor: monitor) }
        guard enabled != self.enabled else { return }
        self.enabled = enabled
        recompute()
    }

    func updateRecords(_ records: [AgentProgramStatusEntry], now: Date = Date()) {
        let previous = input.root?.state
        input.records = records
        _ = refreshFile()
        input.rootActiveSince = AgentIndicatorRules.nextRootActiveSince(
            previous: previous,
            current: input.root?.state,
            previousSince: input.rootActiveSince,
            now: now.timeIntervalSince1970)
        if input.root?.state != previous {
            AgentStatusMonitor.logger.debug(
                "agent root tty=\(self.tty ?? "-", privacy: .public) root=\(self.input.root?.state.rawValue ?? "none", privacy: .public) activeSince=\(self.input.rootActiveSince.map { String(format: "%.3f", $0) } ?? "-", privacy: .public)")
        }
        recompute()
    }

    private func recompute() {
        let next = enabled ? AgentIndicatorRules.decide(input) : nil
        details = AgentIndicatorRules.details(input, indicator: next)
        guard next != candidate else { return }
        candidate = next
        settle?.cancel()
        settle = nil

        if AgentIndicatorRules.appliesImmediately(next) || !enabled {
            apply(next)
            return
        }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.candidate == next else { return }
            self.apply(next)
        }
        settle = work
        DispatchQueue.main.asyncAfter(deadline: .now() + AgentIndicatorRules.settleDelay, execute: work)
    }

    private func apply(_ next: AgentIndicator?) {
        guard next != shown else { return }
        shown = next
        AgentStatusMonitor.logger.info(
            "agent indicator tty=\(self.tty ?? "-", privacy: .public) phase=\(next?.phase.rawValue ?? "none", privacy: .public) reasons=\(next?.reasons.count ?? 0)")
    }
}
