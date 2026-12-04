// Prints the result of every Specter SplitTree operation on every tree with up to 6
// leaves (and some random larger trees), one line per operation, with ratios as bit
// patterns. Two versions of SplitTree.swift behave the same on these inputs when their
// outputs are byte-identical. Used to check that a refactor does not change behavior.
//
//   scripts/splittree/dump.sh > out.txt
import AppKit

final class V: NSView, Codable, Identifiable {
    let id: Int
    init(_ id: Int) { self.id = id; super.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError() }
    required init(from decoder: Decoder) throws {
        id = try decoder.singleValueContainer().decode(Int.self)
        super.init(frame: .zero)
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(id)
    }
}

typealias T = SplitTree<V>
typealias N = T.Node

struct Rng {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
    mutating func int(_ n: Int) -> Int { Int(next() % UInt64(n)) }
    mutating func ratio() -> Double { 0.1 + 0.8 * Double(next() >> 11) / 9_007_199_254_740_992.0 }
}

indirect enum Shape {
    case leaf
    case split(T.Direction, Shape, Shape)

    static func all(_ n: Int) -> [Shape] {
        if n == 1 { return [.leaf] }
        var out: [Shape] = []
        for k in 1..<n {
            for l in all(k) { for r in all(n - k) {
                out.append(.split(.horizontal, l, r))
                out.append(.split(.vertical, l, r))
            } }
        }
        return out
    }

    static func random(_ n: Int, _ rng: inout Rng) -> Shape {
        if n == 1 { return .leaf }
        let k = 1 + rng.int(n - 1)
        return .split(rng.int(2) == 0 ? .horizontal : .vertical, random(k, &rng), random(n - k, &rng))
    }
}

var nextId = 0
func fresh() -> V { nextId += 1; return V(nextId) }

func build(_ s: Shape, _ rng: inout Rng, half: Bool) -> N {
    switch s {
    case .leaf: return .leaf(view: fresh())
    case .split(let d, let l, let r):
        let ratio = half ? 0.5 : rng.ratio()
        return .split(.init(direction: d, ratio: ratio, left: build(l, &rng, half: half), right: build(r, &rng, half: half)))
    }
}

func show(_ n: N?) -> String {
    guard let n else { return "-" }
    switch n {
    case .leaf(let v): return "\(v.id)"
    case .split(let s):
        return "\(s.direction == .horizontal ? "h" : "v")[\(String(s.ratio.bitPattern, radix: 16))](\(show(s.left)),\(show(s.right)))"
    }
}

func show(_ t: T) -> String {
    let z: String
    if let zoomed = t.zoomed, let root = t.root, let p = root.path(to: zoomed) {
        z = p.path.map { $0 == .left ? "l" : "r" }.joined()
    } else {
        z = t.zoomed == nil ? "-" : "?"
    }
    return "\(show(t.root)) z=\(z)"
}

func nodes(_ n: N) -> [N] {
    guard case .split(let s) = n else { return [n] }
    return [n] + nodes(s.left) + nodes(s.right)
}

let dirs: [T.NewDirection] = [.left, .right, .up, .down]
var out = ""

func dump(_ root: N) {
    out += "T \(show(root))\n"
    let tree = T(root: root, zoomed: nil)
    let leaves = root.leaves()
    for at in leaves {
        for d in dirs {
            let r = try? tree.insertingEqualized(view: fresh(), at: at, direction: d)
            out += "ins \(at.id) \(d) \(r.map(show) ?? "throw")\n"
        }
    }
    for d in dirs {
        let zt = T(root: root, zoomed: .leaf(view: leaves[0]))
        let r = try? zt.insertingAtRoot(view: fresh(), direction: d)
        out += "root \(d) \(r.map(show) ?? "throw")\n"
    }
    let all = nodes(root)
    let zooms: [N?] = [nil] + (all.count <= 9 ? all : Array(all.prefix(3)))
    for target in all {
        for z in zooms {
            let t = T(root: root, zoomed: z)
            out += "rm \(show(target)) z=\(z.map(show) ?? "-") \(show(t.removingEqualized(target)))\n"
        }
    }
    out += "rm missing \(show(tree.removingEqualized(.leaf(view: V(-1)))))\n"
    for d in [T.Direction.horizontal, .vertical] {
        out += "seg \(d) \(show(root.equalizingSegments(along: d)))\n"
        for v in leaves {
            out += "around \(v.id) \(d) \(show(tree.equalizingSegments(around: v, along: d)))\n"
            let zt = T(root: root, zoomed: .leaf(view: leaves[0]))
            out += "aroundz \(v.id) \(d) \(show(zt.equalizingSegments(around: v, along: d)))\n"
        }
    }
}

@main enum Dump {
    static func main() {
        var rng = Rng(state: 0xD0_0D)
        for n in 1...6 {
            for s in Shape.all(n) {
                dump(build(s, &rng, half: false))
                dump(build(s, &rng, half: true))
            }
        }
        for _ in 0..<300 {
            dump(build(Shape.random(1 + rng.int(14), &rng), &rng, half: false))
        }
        FileHandle.standardOutput.write(out.data(using: .utf8)!)
    }
}
