import AppKit
import Testing
@testable import Ghostty

// Property tests for the Specter additions to SplitTree: insertingEqualized,
// equalizingSegments(around:along:), removingEqualized and insertingAtRoot.
//
// Every check below runs on two sets of inputs:
// - every tree shape with 1 to 6 leaves and every direction of every split
//   (1,619 trees), with ratios drawn from a seeded PRNG so that no ratio is 0.5;
// - random trees with 1 to 12 leaves from the same seeded PRNG.
//
// The checks compute the expected shares from the ratios on their own and do not call
// `equalizingSegments`, so a check does not pass just because it repeats the code under
// test. `scripts/splittree/test.sh` runs these tests without launching the app, and
// `scripts/splittree/reverts.sh` checks that each bug test fails with its fix reverted.

private typealias PTree = SplitTree<MockView>
private typealias PNode = PTree.Node
private typealias PDir = PTree.Direction
private typealias PNewDir = PTree.NewDirection
private typealias PComp = PTree.Path.Component

/// SplitMix64 (Steele, Lea, Flood 2014). Seeded so that every run sees the same inputs.
private struct SplitMix64 {
    var state: UInt64

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    mutating func int(_ upperBound: Int) -> Int { Int(next() % UInt64(upperBound)) }

    /// A ratio in [0.1, 0.9). It is 0.5 with probability about 2^-53.
    mutating func ratio() -> Double { 0.1 + 0.8 * Double(next() >> 11) / 9_007_199_254_740_992.0 }
}

/// A tree shape with directions but without views or ratios.
private indirect enum Shape {
    case leaf
    case split(PDir, Shape, Shape)

    static func all(leaves n: Int) -> [Shape] {
        if n == 1 { return [.leaf] }
        var result: [Shape] = []
        for k in 1..<n {
            for l in all(leaves: k) {
                for r in all(leaves: n - k) {
                    result.append(.split(.horizontal, l, r))
                    result.append(.split(.vertical, l, r))
                }
            }
        }
        return result
    }

    static func random(leaves n: Int, _ rng: inout SplitMix64) -> Shape {
        if n == 1 { return .leaf }
        let k = 1 + rng.int(n - 1)
        let dir: PDir = rng.int(2) == 0 ? .horizontal : .vertical
        return .split(dir, random(leaves: k, &rng), random(leaves: n - k, &rng))
    }

    func build(_ rng: inout SplitMix64) -> PNode {
        switch self {
        case .leaf:
            return .leaf(view: MockView())
        case .split(let dir, let l, let r):
            let ratio = rng.ratio()
            return .split(.init(direction: dir, ratio: ratio, left: l.build(&rng), right: r.build(&rng)))
        }
    }
}

/// The inputs for every check: all trees with up to 6 leaves, then random trees.
private func forEachTree(seed: UInt64, randomCount: Int = 1500, _ body: (PNode, inout SplitMix64) -> Void) {
    var rng = SplitMix64(state: seed)
    for n in 1...6 {
        for shape in Shape.all(leaves: n) {
            body(shape.build(&rng), &rng)
        }
    }
    for _ in 0..<randomCount {
        let n = 1 + rng.int(12)
        body(Shape.random(leaves: n, &rng).build(&rng), &rng)
    }
}

// MARK: - Independent helpers

private func prefix(_ path: [PComp], _ depth: Int) -> PTree.Path { .init(path: Array(path.prefix(depth))) }

/// The share of each segment along `direction`, with `node` taking `scale` of the axis.
/// A segment is a leaf or a split in the other direction.
private func shares(_ node: PNode, along direction: PDir, scale: Double = 1) -> [Double] {
    if case .split(let s) = node, s.direction == direction {
        return shares(s.left, along: direction, scale: scale * s.ratio)
            + shares(s.right, along: direction, scale: scale * (1 - s.ratio))
    }
    return [scale]
}

private func isEven(_ xs: [Double]) -> Bool {
    let k = Double(xs.count)
    return xs.allSatisfy { abs($0 - 1 / k) < 1e-9 }
}

/// The depth of the top of the run of `direction` splits that contains the node at
/// `depth` on `path`: walk toward the root while the node above is a `direction` split.
private func runTop(_ root: PNode, _ path: [PComp], from depth: Int, along direction: PDir) -> Int {
    var top = depth
    while top > 0, case .split(let s) = root.node(at: prefix(path, top - 1)), s.direction == direction {
        top -= 1
    }
    return top
}

/// The paths of the `direction` splits that belong to the run whose top is at `top`.
private func runSplitPaths(_ root: PNode, top: [PComp], along direction: PDir) -> Set<[PComp]> {
    guard let node = root.node(at: .init(path: top)),
          case .split(let s) = node, s.direction == direction else { return [] }
    return Set([top])
        .union(runSplitPaths(root, top: top + [.left], along: direction))
        .union(runSplitPaths(root, top: top + [.right], along: direction))
}

/// The paths where the ratios of `a` and `b` differ, or nil if they differ in shape,
/// direction or leaf identity.
private func ratioDiffs(_ a: PNode, _ b: PNode, at path: [PComp] = []) -> Set<[PComp]>? {
    switch (a, b) {
    case let (.leaf(va), .leaf(vb)):
        return va === vb ? [] : nil
    case let (.split(sa), .split(sb)):
        guard sa.direction == sb.direction,
              let l = ratioDiffs(sa.left, sb.left, at: path + [.left]),
              let r = ratioDiffs(sa.right, sb.right, at: path + [.right]) else { return nil }
        return l.union(r).union(sa.ratio == sb.ratio ? [] : [path])
    default:
        return nil
    }
}

private func allRatios(_ node: PNode) -> [Double] {
    guard case .split(let s) = node else { return [] }
    return [s.ratio] + allRatios(s.left) + allRatios(s.right)
}

/// Every maximal run of same-direction splits gives its segments equal shares.
private func allRunsEven(_ node: PNode, parentDirection: PDir? = nil) -> Bool {
    guard case .split(let s) = node else { return true }
    if s.direction != parentDirection, !isEven(shares(node, along: s.direction)) { return false }
    return allRunsEven(s.left, parentDirection: s.direction)
        && allRunsEven(s.right, parentDirection: s.direction)
}

private func ids(_ views: [MockView]) -> [ObjectIdentifier] { views.map(ObjectIdentifier.init) }

private func describe(_ node: PNode?) -> String {
    guard let node else { return "nil" }
    switch node {
    case .leaf(let v): return "L\(v.id.uuidString.prefix(4))"
    case .split(let s):
        let d = s.direction == .horizontal ? "h" : "v"
        return "\(d)(\(String(format: "%.3f", s.ratio)), \(describe(s.left)), \(describe(s.right)))"
    }
}

// MARK: - Checks

/// The invariants checked here. The raw value is used in the report.
enum SplitInvariant: String, CaseIterable, Sendable {
    // insertingEqualized (6844c8ed3)
    case insertLeafSequence
    case insertRunEven
    case insertOutsideRunUnchanged
    case insertResetsZoom
    // removingEqualized (9544b4158, 23df7df1c)
    case removeLeafSequence
    case removeRunEven
    case removeMergedRunEven
    case removeOutsideRunsUnchanged
    case removeZoomLeafLikeRemoving
    case removeZoomSplitLikeRemoving
    case removeRootOrMissingLikeRemoving
    // insertingAtRoot (1dae4e8cc)
    case rootLeafSequence
    case rootNewViewSpansFullAxis
    case rootRunEven
    case rootOutsideRunUnchanged
    case rootResetsZoom
    // equalizingSegments
    case segmentsIdempotent
    case segmentsAroundNoRunUnchanged
    // all operations
    case ratiosInOpenInterval
    case equalizedOpsKeepAllRunsEven
}

struct SplitPropertyReport: Sendable {
    var failures: [SplitInvariant: [String]] = [:]
    var cases: [SplitInvariant: Int] = [:]
    /// Cases where the property could fail: the run had 2 or more segments, or the
    /// merge happened, and so on. A test that never sees such a case proves nothing.
    var nontrivial: [SplitInvariant: Int] = [:]

    mutating func check(_ inv: SplitInvariant, _ ok: Bool, nontrivial isNontrivial: Bool = true, _ msg: @autoclosure () -> String) {
        cases[inv, default: 0] += 1
        if isNontrivial { nontrivial[inv, default: 0] += 1 }
        if !ok, failures[inv, default: []].count < 5 { failures[inv, default: []].append(msg()) }
    }
}

private let newDirections: [PNewDir] = [.left, .right, .up, .down]

private func checkInsert(_ root: PNode, _ report: inout SplitPropertyReport) {
    let tree = PTree(root: root, zoomed: nil)
    let leaves = root.leaves()
    for at in leaves {
        for dir in newDirections {
            let new = MockView()
            guard let r = try? tree.insertingEqualized(view: new, at: at, direction: dir),
                  let s = try? tree.inserting(view: new, at: at, direction: dir),
                  let rr = r.root, let sr = s.root else {
                report.check(.insertLeafSequence, false, "insertingEqualized threw on \(describe(root))")
                continue
            }
            let ctx = "insert \(dir) at L\(at.id.uuidString.prefix(4)) into \(describe(root)) -> \(describe(rr))"

            var expected = leaves
            let i = leaves.firstIndex { $0 === at }!
            expected.insert(new, at: dir == .left || dir == .up ? i : i + 1)
            report.check(.insertLeafSequence, ids(rr.leaves()) == ids(expected), ctx)

            let d = dir.splitDirection
            let path = rr.path(to: .leaf(view: new))!.path
            let top = runTop(rr, path, from: path.count, along: d)
            let segs = shares(rr.node(at: prefix(path, top))!, along: d)
            report.check(.insertRunEven, isEven(segs), nontrivial: segs.count >= 3, "\(ctx) shares \(segs)")

            let allowed = runSplitPaths(rr, top: Array(path.prefix(top)), along: d)
            let diffs = ratioDiffs(rr, sr)
            report.check(.insertOutsideRunUnchanged, diffs.map { $0.isSubset(of: allowed) } ?? false,
                         nontrivial: allRatios(sr).count > allowed.count, ctx)

            report.check(.insertResetsZoom, r.zoomed == nil, ctx)
            report.check(.ratiosInOpenInterval, allRatios(rr).allSatisfy { $0 > 0 && $0 < 1 }, ctx)
        }
    }
}

private func checkRemove(_ root: PNode, _ rng: inout SplitMix64, _ report: inout SplitPropertyReport) {
    // Every node is a target: leaves are what the app removes, splits are allowed by the API.
    var targets: [[PComp]] = []
    func collect(_ node: PNode, _ path: [PComp]) {
        targets.append(path)
        if case .split(let s) = node {
            collect(s.left, path + [.left])
            collect(s.right, path + [.right])
        }
    }
    collect(root, [])

    for path in targets {
        let target = root.node(at: .init(path: path))!
        let tree = PTree(root: root, zoomed: nil)
        let r = tree.removingEqualized(target)
        let s = tree.removing(target)
        let ctx = "remove \(describe(target)) from \(describe(root)) -> \(describe(r.root))"

        if path.isEmpty {
            report.check(.removeRootOrMissingLikeRemoving, r.root == nil && s.root == nil, ctx)
            continue
        }
        guard let rr = r.root, let sr = s.root else {
            report.check(.removeLeafSequence, false, ctx)
            continue
        }

        let removedLeaves = Set(ids(target.leaves()))
        report.check(.removeLeafSequence,
                     ids(rr.leaves()) == ids(root.leaves()).filter { !removedLeaves.contains($0) }, ctx)

        guard case .split(let parent) = root.node(at: prefix(path, path.count - 1)) else { continue }
        let d = parent.direction
        let siblingDepth = path.count - 1
        let top = runTop(rr, path, from: siblingDepth, along: d)
        let segs = shares(rr.node(at: prefix(path, top))!, along: d)
        report.check(.removeRunEven, isEven(segs), nontrivial: segs.count >= 2, "\(ctx) shares \(segs)")
        var allowed = runSplitPaths(rr, top: Array(path.prefix(top)), along: d)

        // The sibling is a split in the other direction and the split above it has
        // the same direction: the sibling's segments joined that run.
        if siblingDepth > 0,
           case .split(let sib) = rr.node(at: prefix(path, siblingDepth)), sib.direction != d,
           case .split(let above) = rr.node(at: prefix(path, siblingDepth - 1)), above.direction == sib.direction {
            let top2 = runTop(rr, path, from: siblingDepth - 1, along: sib.direction)
            let segs2 = shares(rr.node(at: prefix(path, top2))!, along: sib.direction)
            report.check(.removeMergedRunEven, isEven(segs2), "\(ctx) merged shares \(segs2)")
            allowed.formUnion(runSplitPaths(rr, top: Array(path.prefix(top2)), along: sib.direction))
        }

        let diffs = ratioDiffs(rr, sr)
        report.check(.removeOutsideRunsUnchanged, diffs.map { $0.isSubset(of: allowed) } ?? false,
                     nontrivial: allRatios(sr).count > allowed.count, ctx)
        report.check(.ratiosInOpenInterval, allRatios(rr).allSatisfy { $0 > 0 && $0 < 1 }, ctx)

        // Zoom: the app only zooms leaves. A zoomed split is checked separately.
        // Every node is zoomed in trees with up to 5 leaves, 3 random nodes otherwise.
        let zoomPaths = targets.count <= 9
            ? targets.filter { !$0.isEmpty }
            : (0..<3).map { _ in targets[1 + rng.int(targets.count - 1)] }
        for zpath in zoomPaths {
            let zoomedNode = root.node(at: .init(path: zpath))!
            let zt = PTree(root: root, zoomed: zoomedNode)
            let zr = zt.removingEqualized(target).zoomed
            let zs = zt.removing(target).zoomed
            let same = (zr == nil && zs == nil) || (zr != nil && zs != nil && zr! == zs!)
            if case .leaf = zoomedNode {
                report.check(.removeZoomLeafLikeRemoving, same,
                             "\(ctx) zoomed \(describe(zoomedNode)): removingEqualized \(describe(zr)), removing \(describe(zs))")
            } else {
                report.check(.removeZoomSplitLikeRemoving, same,
                             "\(ctx) zoomed \(describe(zoomedNode)): removingEqualized \(describe(zr)), removing \(describe(zs))")
            }
        }
    }

    // A node that is not in the tree.
    let missing: PNode = .leaf(view: MockView())
    let tree = PTree(root: root, zoomed: nil)
    let r = tree.removingEqualized(missing).root
    report.check(.removeRootOrMissingLikeRemoving, r != nil && r! == root, "remove missing from \(describe(root))")
}

private func checkInsertAtRoot(_ root: PNode, _ report: inout SplitPropertyReport) {
    for dir in newDirections {
        let new = MockView()
        // Zoom a leaf first so that resetting it is visible.
        let zoomed = PTree(root: root, zoomed: .leaf(view: root.leftmostLeaf()))
        guard let r = try? zoomed.insertingAtRoot(view: new, direction: dir), let rr = r.root else {
            report.check(.rootLeafSequence, false, "insertingAtRoot threw on \(describe(root))")
            continue
        }
        let ctx = "insertAtRoot \(dir) into \(describe(root)) -> \(describe(rr))"
        let first = dir == .left || dir == .up
        let expected = first ? [new] + root.leaves() : root.leaves() + [new]
        report.check(.rootLeafSequence, ids(rr.leaves()) == ids(expected), ctx)

        let d = dir.splitDirection
        var spans = false
        if case .split(let s) = rr, s.direction == d, case .leaf(let v) = first ? s.left : s.right, v === new {
            spans = true
        }
        report.check(.rootNewViewSpansFullAxis, spans, ctx)

        let segs = shares(rr, along: d)
        report.check(.rootRunEven, isEven(segs), nontrivial: segs.count >= 3, "\(ctx) shares \(segs)")

        // Compared with wrapping the old root by hand, only the root run changes.
        let wrapped: PNode = .split(.init(direction: d, ratio: 0.5,
                                          left: first ? .leaf(view: new) : root,
                                          right: first ? root : .leaf(view: new)))
        let allowed = runSplitPaths(rr, top: [], along: d)
        report.check(.rootOutsideRunUnchanged, ratioDiffs(rr, wrapped).map { $0.isSubset(of: allowed) } ?? false,
                     nontrivial: allRatios(wrapped).count > allowed.count, ctx)
        report.check(.rootResetsZoom, r.zoomed == nil, nontrivial: root.leaves().count >= 2, ctx)
        report.check(.ratiosInOpenInterval, allRatios(rr).allSatisfy { $0 > 0 && $0 < 1 }, ctx)
    }
}

private func checkSegments(_ root: PNode, _ report: inout SplitPropertyReport) {
    for d in [PDir.horizontal, .vertical] {
        let once = root.equalizingSegments(along: d)
        report.check(.segmentsIdempotent, once.equalizingSegments(along: d) == once, describe(root))

        let tree = PTree(root: root, zoomed: nil)
        for v in root.leaves() {
            let path = root.path(to: .leaf(view: v))!.path
            let parentIsD: Bool
            if path.isEmpty {
                parentIsD = false
            } else if case .split(let s) = root.node(at: prefix(path, path.count - 1)), s.direction == d {
                parentIsD = true
            } else {
                parentIsD = false
            }
            let around = tree.equalizingSegments(around: v, along: d)
            if parentIsD {
                report.check(.segmentsIdempotent,
                             around.equalizingSegments(around: v, along: d).root == around.root, describe(root))
            } else {
                report.check(.segmentsAroundNoRunUnchanged, around.root == root, describe(root))
            }
        }
        let missing = tree.equalizingSegments(around: MockView(), along: d)
        report.check(.segmentsAroundNoRunUnchanged, missing.root == root, describe(root))
    }
}

/// Builds trees from one pane with the operations the app uses (new_split,
/// new_split_root, close) and checks after each step that every run is even.
private func checkEqualizedWalk(seed: UInt64, walks: Int, steps: Int, _ report: inout SplitPropertyReport) {
    var rng = SplitMix64(state: seed)
    for _ in 0..<walks {
        var tree = PTree(view: MockView())
        var log: [String] = []
        for _ in 0..<steps {
            let leaves = tree.root?.leaves() ?? []
            let op = leaves.count <= 1 ? rng.int(2) : rng.int(3)
            let dir = newDirections[rng.int(4)]
            switch op {
            case 0:
                let at = leaves[rng.int(leaves.count)]
                tree = (try? tree.insertingEqualized(view: MockView(), at: at, direction: dir)) ?? tree
                log.append("split \(dir)")
            case 1:
                tree = (try? tree.insertingAtRoot(view: MockView(), direction: dir)) ?? tree
                log.append("root \(dir)")
            default:
                let v = leaves[rng.int(leaves.count)]
                tree = tree.removingEqualized(.leaf(view: v))
                log.append("close")
            }
            guard let root = tree.root else { break }
            report.check(.equalizedOpsKeepAllRunsEven, allRunsEven(root),
                         nontrivial: root.leaves().count >= 3,
                         "\(log.joined(separator: ", ")) -> \(describe(root))")
        }
    }
}

// MARK: - Report

private let propertyReport: SplitPropertyReport = {
    var report = SplitPropertyReport()
    forEachTree(seed: 0x5EC7_E201) { root, _ in checkInsert(root, &report) }
    forEachTree(seed: 0x5EC7_E202) { root, rng in checkRemove(root, &rng, &report) }
    forEachTree(seed: 0x5EC7_E203) { root, _ in checkInsertAtRoot(root, &report) }
    forEachTree(seed: 0x5EC7_E204) { root, _ in checkSegments(root, &report) }
    checkEqualizedWalk(seed: 0x5EC7_E205, walks: 500, steps: 30, &report)

    // One line per invariant for the evidence log: cases, nontrivial cases, failures.
    for inv in SplitInvariant.allCases {
        print("SPLITPROP \(inv.rawValue) cases=\(report.cases[inv] ?? 0) nontrivial=\(report.nontrivial[inv] ?? 0) failures=\(report.failures[inv]?.count ?? 0)")
    }
    return report
}()

struct SplitTreePropertyTests {
    private func expectHolds(_ inv: SplitInvariant, minNontrivial: Int = 100,
                             sourceLocation: SourceLocation = #_sourceLocation) {
        let report = propertyReport
        #expect((report.nontrivial[inv] ?? 0) >= minNontrivial,
                "\(inv.rawValue): only \(report.nontrivial[inv] ?? 0) nontrivial cases",
                sourceLocation: sourceLocation)
        for failure in report.failures[inv] ?? [] {
            Issue.record("\(inv.rawValue): \(failure)", sourceLocation: sourceLocation)
        }
    }

    // MARK: Bug fixes

    /// 6844c8ed3: splitting twice to the right gave 2:1:1. After insertingEqualized every
    /// segment of the run that contains the new view has the same share.
    @Test func bug6844InsertingEqualizedEvensTheRun() { expectHolds(.insertRunEven) }

    /// 9544b4158: closing the middle of 1:1:1 gave 1:2. After removingEqualized every
    /// segment of the run that contains the sibling's new position has the same share.
    @Test func bug9544RemovingEqualizedEvensTheSiblingRun() { expectHolds(.removeRunEven) }

    /// 23df7df1c: closing c1 in v(P, h(c1, v(c2, g2))) left 2:1:1. When the sibling is a
    /// split in the other direction and joins a run of that direction, the run is even.
    @Test func bug23dfRemovingEqualizedEvensTheMergedRun() { expectHolds(.removeMergedRunEven) }

    // MARK: Invariants

    @Test func insertingEqualizedKeepsLeafOrder() { expectHolds(.insertLeafSequence) }
    @Test func insertingEqualizedChangesOnlyTheRun() { expectHolds(.insertOutsideRunUnchanged) }
    @Test func insertingEqualizedResetsZoom() { expectHolds(.insertResetsZoom) }
    @Test func removingEqualizedKeepsLeafOrder() { expectHolds(.removeLeafSequence) }
    @Test func removingEqualizedChangesOnlyTheRuns() { expectHolds(.removeOutsideRunsUnchanged) }
    @Test func removingEqualizedZoomedLeafLikeRemoving() { expectHolds(.removeZoomLeafLikeRemoving) }
    @Test func removingEqualizedRootOrMissingLikeRemoving() { expectHolds(.removeRootOrMissingLikeRemoving) }
    @Test func insertingAtRootKeepsLeafOrder() { expectHolds(.rootLeafSequence) }
    @Test func insertingAtRootNewViewSpansFullAxis() { expectHolds(.rootNewViewSpansFullAxis) }
    @Test func insertingAtRootEvensTheRootRun() { expectHolds(.rootRunEven) }
    @Test func insertingAtRootChangesOnlyTheRootRun() { expectHolds(.rootOutsideRunUnchanged) }
    @Test func insertingAtRootResetsZoom() { expectHolds(.rootResetsZoom) }
    @Test func equalizingSegmentsIsIdempotent() { expectHolds(.segmentsIdempotent) }
    @Test func equalizingSegmentsAroundWithoutRunIsUnchanged() { expectHolds(.segmentsAroundNoRunUnchanged) }
    @Test func ratiosStayInOpenInterval() { expectHolds(.ratiosInOpenInterval) }
    @Test func equalizedOperationsKeepEveryRunEven() { expectHolds(.equalizedOpsKeepAllRunsEven) }

    // MARK: Counterexamples

    /// Counterexample, kept as a known issue: when the zoomed node is a split whose ratio
    /// removingEqualized changes, the zoom is dropped, while removing keeps it. The app
    /// only zooms leaves (ghosttyDidToggleSplitZoom zooms `node(view:)`), so this is not
    /// reachable from the UI. The test fails once the behavior changes, so that this
    /// comment and the invariant table get updated.
    @Test func removingEqualizedZoomedSplitLikeRemoving() {
        withKnownIssue("removingEqualized drops a zoomed split whose ratio it changes") {
            expectHolds(.removeZoomSplitLikeRemoving)
        }
    }

    /// The smallest case of the counterexample above: h(A, h(B, C)) with h(B, C) zoomed,
    /// then A is closed.
    @Test func removingEqualizedDropsZoomedSplitWhoseRatioChanges() throws {
        let a = MockView(), b = MockView(), c = MockView()
        let inner: PNode = .split(.init(direction: .horizontal, ratio: 0.3, left: .leaf(view: b), right: .leaf(view: c)))
        let root: PNode = .split(.init(direction: .horizontal, ratio: 0.2, left: .leaf(view: a), right: inner))
        let tree = PTree(root: root, zoomed: inner)
        #expect(tree.removing(.leaf(view: a)).zoomed == inner)
        withKnownIssue("removingEqualized drops a zoomed split whose ratio it changes") {
            #expect(tree.removingEqualized(.leaf(view: a)).zoomed != nil)
        }
    }
}
