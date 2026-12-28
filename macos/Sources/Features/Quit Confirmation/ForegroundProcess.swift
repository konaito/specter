import Darwin

struct ForegroundProcess: Equatable {
    let pid: pid_t
    let name: String

    private static let idleNames: Set<String> = [
        "login",
        "sh", "bash", "zsh", "dash", "ksh", "csh", "tcsh",
        "fish", "nu", "elvish", "pwsh", "xonsh",
    ]

    var isShellOrLogin: Bool {
        let base = name.hasPrefix("-") ? String(name.dropFirst()) : name
        return Self.idleNames.contains(base)
    }

    static func members(ofGroup pgid: pid_t) -> [ForegroundProcess] {
        guard pgid > 0 else { return [] }
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PGRP, pgid]
        var size = 0
        guard sysctl(&mib, UInt32(mib.count), nil, &size, nil, 0) == 0, size > 0 else { return [] }

        let stride = MemoryLayout<kinfo_proc>.stride
        var processes = [kinfo_proc](repeating: kinfo_proc(), count: size / stride + 16)
        size = processes.count * stride
        guard sysctl(&mib, UInt32(mib.count), &processes, &size, nil, 0) == 0 else { return [] }

        return processes.prefix(size / stride)
            .filter { Int32($0.kp_proc.p_stat) != SZOMB }
            .map { process in
                let name = withUnsafeBytes(of: process.kp_proc.p_comm) { bytes in
                    String(decoding: bytes.prefix(while: { $0 != 0 }), as: UTF8.self)
                }
                return ForegroundProcess(pid: process.kp_proc.p_pid, name: name)
            }
    }

    static func isSessionRunning(inGroup pgid: pid_t) -> Bool {
        members(ofGroup: pgid).contains { !$0.isShellOrLogin }
    }
}
