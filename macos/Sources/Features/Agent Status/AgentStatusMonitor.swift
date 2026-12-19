import Combine
import Darwin
import Foundation
import os

final class AgentStatusMonitor: ObservableObject {
    static let shared = AgentStatusMonitor()

    static let logger = Logger(
        subsystem: Bundle.main.bundleIdentifier ?? "jp.fybe.specter",
        category: "agent-status")

    static var defaultDirectory: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".local/state/specter/agent-status", isDirectory: true)
    }

    @Published private(set) var filesByTTY: [String: AgentStatusFile] = [:]

    let directory: URL
    let rescanInterval: TimeInterval
    private let queue = DispatchQueue(label: "jp.fybe.specter.agent-status", qos: .utility)
    private var source: DispatchSourceFileSystemObject?
    private var timer: DispatchSourceTimer?
    private var pendingScan = false
    private var started = false
    private var cache: [String: CachedFile] = [:]
    private var lastMatch: [String: AgentStatusMatch] = [:]

    private struct FileKey: Equatable {
        var inode: UInt64
        var size: Int64
        var mtimeSec: Int
        var mtimeNsec: Int
    }

    private struct CachedFile {
        var key: FileKey
        var file: AgentStatusFile?
    }

    init(directory: URL = AgentStatusMonitor.defaultDirectory, rescanInterval: TimeInterval = 2) {
        self.directory = directory
        self.rescanInterval = rescanInterval
    }

    func start() {
        queue.async { [weak self] in
            guard let self, !self.started else { return }
            self.started = true
            try? FileManager.default.createDirectory(at: self.directory, withIntermediateDirectories: true)
            self.watchDirectory()
            let timer = DispatchSource.makeTimerSource(queue: self.queue)
            timer.schedule(deadline: .now() + self.rescanInterval, repeating: self.rescanInterval, leeway: .milliseconds(250))
            timer.setEventHandler { [weak self] in
                guard let self else { return }
                if self.source == nil { self.watchDirectory() }
                self.scan()
            }
            timer.resume()
            self.timer = timer
            self.scan()
        }
    }

    private func watchDirectory() {
        let fd = open(directory.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd,
            eventMask: [.write, .rename, .delete, .link, .extend, .attrib],
            queue: queue)
        source.setEventHandler { [weak self] in
            guard let self else { return }
            if source.data.contains(.delete) || source.data.contains(.rename) {
                source.cancel()
                self.source = nil
            }
            self.scheduleScan()
        }
        source.setCancelHandler { close(fd) }
        source.resume()
        self.source = source
    }

    private func scheduleScan() {
        guard !pendingScan else { return }
        pendingScan = true
        queue.asyncAfter(deadline: .now() + .milliseconds(20)) { [weak self] in
            guard let self else { return }
            self.pendingScan = false
            self.scan()
        }
    }

    private func scan() {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        var seen = Set<String>()
        var result: [String: AgentStatusFile] = [:]

        for name in names where name.hasSuffix(".json") && !name.hasPrefix(".") {
            let path = directory.appendingPathComponent(name).path
            seen.insert(path)
            guard let file = load(path: path) else { continue }

            let tty = AgentStatusFile.normalizeTTY(file.tty)
            let match = file.verify(
                process: Self.processSnapshot(pid: file.pid),
                fileTTYDevice: Self.ttyDevice(path: tty))
            if lastMatch[path] != match {
                lastMatch[path] = match
                Self.logger.debug("agent status file name=\(name, privacy: .public) match=\(String(describing: match), privacy: .public)")
            }
            guard match == .matched else { continue }

            if let existing = result[tty], existing.updatedAt >= file.updatedAt { continue }
            result[tty] = file
        }
        cache = cache.filter { seen.contains($0.key) }
        lastMatch = lastMatch.filter { seen.contains($0.key) }

        DispatchQueue.main.async { [weak self] in
            guard let self, self.filesByTTY != result else { return }
            self.filesByTTY = result
        }
    }

    private func load(path: String) -> AgentStatusFile? {
        var st = stat()
        guard lstat(path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else { return nil }
        let key = FileKey(
            inode: UInt64(st.st_ino),
            size: Int64(st.st_size),
            mtimeSec: st.st_mtimespec.tv_sec,
            mtimeNsec: st.st_mtimespec.tv_nsec)
        if let cached = cache[path], cached.key == key { return cached.file }

        var file: AgentStatusFile?
        if st.st_size <= 64 * 1024, let data = FileManager.default.contents(atPath: path) {
            switch AgentStatusFile.parse(data) {
            case .success(let parsed): file = parsed
            case .failure(let err): Self.logger.debug("agent status file rejected name=\((path as NSString).lastPathComponent, privacy: .public) err=\(String(describing: err), privacy: .public)")
            }
        }
        cache[path] = CachedFile(key: key, file: file)
        return file
    }

    static func processSnapshot(pid: Int32) -> AgentProcessSnapshot? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0,
              size >= MemoryLayout<kinfo_proc>.stride,
              info.kp_proc.p_pid == pid else { return nil }
        let tdev = info.kp_eproc.e_tdev
        return AgentProcessSnapshot(
            startSeconds: Int64(info.kp_proc.p_un.__p_starttime.tv_sec),
            ttyDevice: tdev == -1 ? nil : Int32(tdev),
            zombie: Int32(info.kp_proc.p_stat) == SZOMB)
    }

    static func ttyDevice(path: String) -> Int32? {
        var st = stat()
        guard stat(path, &st) == 0, (st.st_mode & S_IFMT) == S_IFCHR else { return nil }
        return Int32(st.st_rdev)
    }
}
