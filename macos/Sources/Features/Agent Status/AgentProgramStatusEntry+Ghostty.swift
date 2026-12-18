import Foundation
import GhosttyKit

extension AgentProgramStatusEntry {
    static func read(from surface: ghostty_surface_t) -> [AgentProgramStatusEntry] {
        let box = ProgramStatusBox()
        let ud = Unmanaged.passUnretained(box).toOpaque()
        ghostty_surface_program_status_foreach(surface, { ud, entry in
            guard let ud, let entry else { return }
            Unmanaged<ProgramStatusBox>.fromOpaque(ud).takeUnretainedValue()
                .entries.append(AgentProgramStatusEntry(c: entry.pointee))
        }, ud)
        return box.entries
    }

    init(c: ghostty_program_status_entry_s) {
        self.init(
            id: Self.string(c.id, c.id_len) ?? "",
            depth: Int(c.depth),
            placeholder: c.placeholder,
            chosen: c.chosen,
            state: Self.state(c.state),
            kind: Self.kind(c.kind),
            progress: c.progress < 0 ? nil : UInt8(c.progress),
            app: Self.string(c.app, c.app_len),
            title: Self.string(c.title, c.title_len),
            msg: Self.string(c.msg, c.msg_len))
    }

    private static func string(_ ptr: UnsafePointer<CChar>?, _ len: UInt) -> String? {
        guard let ptr else { return nil }
        let bytes = UnsafeRawBufferPointer(start: ptr, count: Int(len))
        return String(decoding: bytes, as: UTF8.self)
    }

    private static func state(_ s: ghostty_program_status_state_e) -> State {
        switch s {
        case GHOSTTY_PROGRAM_STATUS_WORKING: return .working
        case GHOSTTY_PROGRAM_STATUS_DONE: return .done
        case GHOSTTY_PROGRAM_STATUS_BLOCKED: return .blocked
        case GHOSTTY_PROGRAM_STATUS_ERROR: return .error
        default: return .idle
        }
    }

    private static func kind(_ k: ghostty_program_status_kind_e) -> Kind {
        switch k {
        case GHOSTTY_PROGRAM_STATUS_KIND_PERMISSION: return .permission
        case GHOSTTY_PROGRAM_STATUS_KIND_QUESTION: return .question
        case GHOSTTY_PROGRAM_STATUS_KIND_AUTH: return .auth
        default: return .none
        }
    }
}

private final class ProgramStatusBox {
    var entries: [AgentProgramStatusEntry] = []
}
