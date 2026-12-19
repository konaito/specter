import CoreGraphics
import Foundation
// usage: winlist <pid>  -> id<TAB>layer<TAB>onscreen<TAB>x,y,w,h<TAB>name
let pid = Int32(CommandLine.arguments[1])!
let info = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]]
for w in info where (w[kCGWindowOwnerPID as String] as? Int32) == pid {
  let id = w[kCGWindowNumber as String] as! Int
  let layer = w[kCGWindowLayer as String] as? Int ?? -1
  let on = w[kCGWindowIsOnscreen as String] as? Bool ?? false
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  let name = w[kCGWindowName as String] as? String ?? ""
  print("\(id)\t\(layer)\t\(on)\t\(b["X"] ?? 0),\(b["Y"] ?? 0),\(b["Width"] ?? 0),\(b["Height"] ?? 0)\t\(name)")
}
