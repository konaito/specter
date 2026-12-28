import AppKit
let a = CommandLine.arguments, pid = pid_t(a[2])!
let app = NSRunningApplication(processIdentifier: pid)!
guard app.bundleIdentifier == "jp.fybe.specter.verify" else { fatalError("not the test app") }
switch a[1] {
case "quit": print("quit sent", app.terminate())
case "key":
  let flags = CGEventFlags(rawValue: a.count > 4 ? UInt64(a[4])! : 0), n = a.count > 5 ? Int(a[5])! : 1, win = a.count > 6 ? Int64(a[6])! : 0
  for i in 0..<n {
    let e = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(a[3])!, keyDown: true)!
    e.flags = flags; if win > 0 { e.setIntegerValueField(CGEventField(rawValue: 51)!, value: win) }; if i > 0 { e.setIntegerValueField(.keyboardEventAutorepeat, value: 1) }
    e.postToPid(pid); usleep(30000)
  }
  let u = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(a[3])!, keyDown: false)!; u.flags = flags; u.postToPid(pid)
case "press", "buttons":
  func attr(_ e: AXUIElement, _ k: String) -> Any? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil }
  func walk(_ e: AXUIElement, _ d: Int) {
    if d > 8 { return }
    if attr(e, "AXRole") as? String == "AXButton", let t = attr(e, "AXTitle") as? String, !t.isEmpty {
      if a[1] == "buttons" { print("button:", t) } else if t == a[3] { print("press", AXUIElementPerformAction(e, "AXPress" as CFString).rawValue); exit(0) }
    }
    if a[1] == "buttons", attr(e, "AXRole") as? String == "AXStaticText" { print("text:", attr(e, "AXValue") ?? "") }
    for c in attr(e, "AXChildren") as? [AXUIElement] ?? [] { walk(c, d + 1) }
  }
  let root = AXUIElementCreateApplication(pid); for k in ["AXFocusedWindow", "AXMainWindow"] { if let w = attr(root, k) { print(k); walk(w as! AXUIElement, 0) } }
default: fatalError()
}
