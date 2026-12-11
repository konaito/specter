// 使い方: axfocus <pid>
// アプリの AXFocusedUIElement（key window の first responder）の役割と、その画面の文字に出ている最後の PANE=<id> を出す。
// focus-live.ts が、AppleScript の focused terminal（controller.focusedSurface）とは別に、実際のキー入力の行き先を見るのに使う。
import ApplicationServices
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
let app = AXUIElementCreateApplication(pid)
func attr(_ e: AXUIElement, _ a: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(e, a as CFString, &v) == .success ? v : nil
}
guard AXIsProcessTrusted() else { print("untrusted\t-"); exit(2) }
guard let fe = attr(app, kAXFocusedUIElementAttribute) else { print("none\t-"); exit(0) }
let el = fe as! AXUIElement
let role = attr(el, kAXRoleAttribute) as? String ?? "?"
let val = attr(el, kAXValueAttribute) as? String ?? ""
let re = try! NSRegularExpression(pattern: "PANE=([0-9A-F-]{36})")
let ms = re.matches(in: val, range: NSRange(val.startIndex..., in: val))
let mark = ms.last.flatMap { Range($0.range(at: 1), in: val).map { String(val[$0]) } } ?? "-"
print("\(role)\t\(mark)")
