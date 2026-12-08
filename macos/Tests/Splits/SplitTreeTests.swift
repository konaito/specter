import AppKit
import Testing
@testable import Ghostty

class MockView: NSView, Codable, Identifiable {
    let id: UUID

    init(id: UUID = UUID()) {
        self.id = id
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError() }

    enum CodingKeys: CodingKey { case id }

    required init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(UUID.self, forKey: .id)
        super.init(frame: .zero)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
    }
}

struct SplitTreeTests {
    /// Creates a two-view horizontal split tree (view1 | view2).
    static func makeHorizontalSplit() throws -> (SplitTree<MockView>, MockView, MockView) {
        let view1 = MockView()
        let view2 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        return (tree, view1, view2)
    }

    /// Creates a two-view horizontal split tree (view1 | view2).
    private func makeHorizontalSplit() throws -> (SplitTree<MockView>, MockView, MockView) {
        try Self.makeHorizontalSplit()
    }

    // MARK: - Empty and Non-Empty

    @Test func emptyTreeIsEmpty() {
        let tree = SplitTree<MockView>()
        #expect(tree.isEmpty)
    }

    @Test func nonEmptyTreeIsNotEmpty() {
        let view1 = MockView()
        let tree = SplitTree<MockView>(view: view1)
        #expect(!tree.isEmpty)
    }

    @Test func isNotSplit() {
        let view1 = MockView()
        let tree = SplitTree<MockView>(view: view1)
        #expect(!tree.isSplit)
    }

    @Test func isSplit() throws {
        let (tree, _, _) = try makeHorizontalSplit()
        #expect(tree.isSplit)
    }

    // MARK: - Contains and Find

    @Test func treeContainsView() {
        let view = MockView()
        let tree = SplitTree<MockView>(view: view)
        #expect(tree.contains(.leaf(view: view)))
    }

    @Test func treeDoesNotContainView() {
        let view = MockView()
        let tree = SplitTree<MockView>()
        #expect(!tree.contains(.leaf(view: view)))
    }

    @Test func findsInsertedView() throws {
        let (tree, view1, _) = try makeHorizontalSplit()
        #expect((tree.find(id: view1.id) != nil))
    }

    @Test func doesNotFindUninsertedView() {
        let view1 = MockView()
        let view2 = MockView()
        let tree = SplitTree<MockView>(view: view1)
        #expect((tree.find(id: view2.id) == nil))
    }

    // MARK: - Removing and Replacing

    @Test func treeDoesNotContainRemovedView() throws {
        var (tree, view1, view2) = try makeHorizontalSplit()
        tree = tree.removing(.leaf(view: view1))
        #expect(!tree.contains(.leaf(view: view1)))
        #expect(tree.contains(.leaf(view: view2)))
    }

    @Test func removingNonexistentNodeLeavesTreeUnchanged() {
        let view1 = MockView()
        let view2 = MockView()
        let tree = SplitTree<MockView>(view: view1)
        let result = tree.removing(.leaf(view: view2))
        #expect(result.contains(.leaf(view: view1)))
        #expect(!result.isEmpty)
    }

    @Test func replacingViewShouldRemoveAndInsertView() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        #expect(tree.contains(.leaf(view: view2)))
        let result = try tree.replacing(node: .leaf(view: view2), with: .leaf(view: view3))
        #expect(result.contains(.leaf(view: view1)))
        #expect(!result.contains(.leaf(view: view2)))
        #expect(result.contains(.leaf(view: view3)))
    }

    @Test func replacingViewWithItselfShouldBeAValidOperation() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let result = try tree.replacing(node: .leaf(view: view2), with: .leaf(view: view2))
        #expect(result.contains(.leaf(view: view1)))
        #expect(result.contains(.leaf(view: view2)))
    }

    // MARK: - Focus Target

    @Test func focusTargetOnEmptyTreeReturnsNil() {
        let tree = SplitTree<MockView>()
        let view = MockView()
        let target = tree.focusTarget(for: .next, from: .leaf(view: view))
        #expect(target == nil)
    }

    @Test func focusTargetShouldFindNextFocusedNode() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let target = tree.focusTarget(for: .next, from: .leaf(view: view1))
        #expect(target === view2)
    }

    @Test func focusTargetShouldFindItselfWhenOnlyView() throws {
        let view1 = MockView()
        let tree = SplitTree<MockView>(view: view1)

        let target = tree.focusTarget(for: .next, from: .leaf(view: view1))
        #expect(target === view1)
    }

    // When there's no next view, wraps around to the first
    @Test func focusTargetShouldHandleWrappingForNextNode() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let target = tree.focusTarget(for: .next, from: .leaf(view: view2))
        #expect(target === view1)
    }

    @Test func focusTargetShouldFindPreviousFocusedNode() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let target = tree.focusTarget(for: .previous, from: .leaf(view: view2))
        #expect(target === view1)
    }

    @Test func focusTargetShouldFindSpatialFocusedNode() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let target = tree.focusTarget(for: .spatial(.left), from: .leaf(view: view2))
        #expect(target === view1)
    }

    // MARK: - Equalized

    @Test func equalizedAdjustsRatioByLeafCount() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view2, direction: .right)

        guard case .split(let before) = tree.root else {
            Issue.record("unexpected node type")
            return
        }
        #expect(abs(before.ratio - 0.5) < 0.001)

        let equalized = tree.equalized()

        if case .split(let s) = equalized.root {
            #expect(abs(s.ratio - 1.0/3.0) < 0.001)
        }
    }

    // MARK: - Inserting at Root

    /// Returns the bounds of each view laid out in a 900x600 area.
    private func layout(_ tree: SplitTree<MockView>) -> [UUID: CGRect] {
        guard let root = tree.root else { return [:] }
        let bounds = root.calculateViewBounds(in: CGRect(x: 0, y: 0, width: 900, height: 600))
        return Dictionary(uniqueKeysWithValues: bounds.map { ($0.view.id, $0.bounds) })
    }

    private func approx(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.001 }

    @Test func insertingAtRootThrowsOnEmptyTree() {
        let tree = SplitTree<MockView>()
        do {
            _ = try tree.insertingAtRoot(view: MockView(), direction: .right)
            Issue.record("expected insertingAtRoot to throw on an empty tree")
        } catch {
            #expect(error is SplitTree<MockView>.SplitError)
        }
    }

    @Test func insertingAtRootOnLeafSplitsInHalf() throws {
        let view1 = MockView()
        let view2 = MockView()
        let tree = try SplitTree<MockView>(view: view1).insertingAtRoot(view: view2, direction: .right)

        let frames = layout(tree)
        #expect(frames[view1.id] == CGRect(x: 0, y: 0, width: 450, height: 600))
        #expect(frames[view2.id] == CGRect(x: 450, y: 0, width: 450, height: 600))
    }

    /// top / bottom stacked, then a root split to the right: the new view is full height
    /// and the stacked column keeps its ratio.
    @Test func insertingAtRootRightIsFullHeight() throws {
        let top = MockView()
        let bottom = MockView()
        let newView = MockView()
        var tree = SplitTree<MockView>(view: top)
        tree = try tree.inserting(view: bottom, at: top, direction: .down)
        tree = try tree.replacing(node: tree.root!, with: tree.root!.resizing(to: 0.3))

        tree = try tree.insertingAtRoot(view: newView, direction: .right)

        let frames = layout(tree)
        #expect(frames[newView.id] == CGRect(x: 450, y: 0, width: 450, height: 600))
        #expect(approx(frames[top.id]!.width, 450))
        #expect(approx(frames[bottom.id]!.width, 450))

        // The stacked column is kept as is, including its 0.3 ratio.
        guard case .split(let rootSplit) = tree.root,
              case .split(let column) = rootSplit.left else {
            Issue.record("unexpected node type")
            return
        }
        #expect(rootSplit.direction == .horizontal)
        #expect(rootSplit.right == .leaf(view: newView))
        #expect(column.direction == .vertical)
        #expect(abs(column.ratio - 0.3) < 0.001)
        #expect(column.left == .leaf(view: top))
        #expect(column.right == .leaf(view: bottom))
    }

    /// Repeating new_split_root:right gives equal-width columns.
    @Test func insertingAtRootRepeatedlyEqualizesColumns() throws {
        let view1 = MockView()
        let view1b = MockView()
        let view2 = MockView()
        let view3 = MockView()
        let view4 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view1b, at: view1, direction: .down)
        tree = try tree.insertingAtRoot(view: view2, direction: .right)
        tree = try tree.insertingAtRoot(view: view3, direction: .right)

        var frames = layout(tree)
        #expect(approx(frames[view1.id]!.width, 300))
        #expect(approx(frames[view1b.id]!.width, 300))
        #expect(approx(frames[view2.id]!.width, 300))
        #expect(approx(frames[view2.id]!.minX, 300))
        #expect(approx(frames[view3.id]!.width, 300))
        #expect(approx(frames[view3.id]!.minX, 600))
        #expect(approx(frames[view3.id]!.height, 600))
        #expect(approx(frames[view1.id]!.height, 300))

        tree = try tree.insertingAtRoot(view: view4, direction: .right)
        frames = layout(tree)
        for view in [view1, view2, view3, view4] {
            #expect(approx(frames[view.id]!.width, 225))
        }
        #expect(approx(frames[view4.id]!.minX, 675))
        #expect(approx(frames[view4.id]!.height, 600))
    }

    /// A column that is split top/bottom and has a left/right split inside one of its
    /// rows still counts as one column, and its inner ratios are kept.
    @Test func insertingAtRootCountsNestedColumnAsOne() throws {
        let a = MockView()
        let b = MockView()
        let c = MockView()
        let d = MockView()
        let newView = MockView()
        // a | (b / (c | d)) with ratio 0.5 everywhere
        var tree = SplitTree<MockView>(view: a)
        tree = try tree.inserting(view: b, at: a, direction: .right)
        tree = try tree.inserting(view: c, at: b, direction: .down)
        tree = try tree.inserting(view: d, at: c, direction: .right)
        let cPath = tree.root!.path(to: .leaf(view: c))!
        let cdSplit = tree.root!.node(at: .init(path: Array(cPath.path.dropLast())))!
        tree = try tree.replacing(node: cdSplit, with: cdSplit.resizing(to: 0.25))

        tree = try tree.insertingAtRoot(view: newView, direction: .right)

        let frames = layout(tree)
        #expect(approx(frames[a.id]!.width, 300))
        #expect(approx(frames[b.id]!.width, 300))
        #expect(approx(frames[newView.id]!.width, 300))
        // c | d keep 1:3 inside the middle column
        #expect(approx(frames[c.id]!.width, 75))
        #expect(approx(frames[d.id]!.width, 225))
    }

    @Test func insertingAtRootLeftAndDown() throws {
        let view1 = MockView()
        let view2 = MockView()
        let left = MockView()
        let bottom = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.insertingAtRoot(view: left, direction: .left)

        var frames = layout(tree)
        #expect(approx(frames[left.id]!.minX, 0))
        #expect(approx(frames[left.id]!.width, 300))
        #expect(approx(frames[left.id]!.height, 600))
        #expect(approx(frames[view1.id]!.minX, 300))
        #expect(approx(frames[view2.id]!.minX, 600))

        tree = try tree.insertingAtRoot(view: bottom, direction: .down)
        frames = layout(tree)
        #expect(approx(frames[bottom.id]!.width, 900))
        #expect(approx(frames[bottom.id]!.height, 300))
        #expect(approx(frames[left.id]!.width, 300))
    }

    @Test func insertingAtRootResetsZoom() throws {
        let (tree, view1, _) = try makeHorizontalSplit()
        let zoomedTree = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: view1))
        #expect(zoomedTree.isZoomed)

        let result = try zoomedTree.insertingAtRoot(view: MockView(), direction: .right)
        #expect(!result.isZoomed)
    }

    // MARK: - Inserting Equalized

    /// Returns the bounds of each view laid out in a 900x600 area, with y growing
    /// downward and the top (left) side of a vertical split getting `ratio` of the
    /// height, the same as the real split view.
    private func spatialFrames(_ tree: SplitTree<MockView>) -> [UUID: CGRect] {
        guard let root = tree.root else { return [:] }
        let spatial = root.spatial(within: CGSize(width: 900, height: 600))
        var result: [UUID: CGRect] = [:]
        for slot in spatial.slots {
            if case .leaf(let view) = slot.node { result[view.id] = slot.bounds }
        }
        return result
    }

    /// Splitting right twice with plain `inserting` gives 2:1:1, and rebalancing the run
    /// around the new view turns that into 1:1:1.
    @Test func equalizingSegmentsTurnsTwoOneOneIntoEqualThirds() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view2, direction: .right)

        var frames = spatialFrames(tree)
        #expect(approx(frames[view1.id]!.width, 450))
        #expect(approx(frames[view2.id]!.width, 225))
        #expect(approx(frames[view3.id]!.width, 225))

        tree = tree.equalizingSegments(around: view3, along: .horizontal)
        frames = spatialFrames(tree)
        #expect(approx(frames[view1.id]!.width, 300))
        #expect(approx(frames[view2.id]!.width, 300))
        #expect(approx(frames[view2.id]!.minX, 300))
        #expect(approx(frames[view3.id]!.width, 300))
        #expect(approx(frames[view3.id]!.minX, 600))
    }

    @Test func insertingEqualizedRightAndDownGiveEqualShares() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.insertingEqualized(view: view2, at: view1, direction: .right)
        tree = try tree.insertingEqualized(view: view3, at: view2, direction: .right)
        var frames = spatialFrames(tree)
        for view in [view1, view2, view3] {
            #expect(approx(frames[view.id]!.width, 300))
            #expect(approx(frames[view.id]!.height, 600))
        }

        let row1 = MockView()
        let row2 = MockView()
        let row3 = MockView()
        tree = SplitTree<MockView>(view: row1)
        tree = try tree.insertingEqualized(view: row2, at: row1, direction: .down)
        tree = try tree.insertingEqualized(view: row3, at: row2, direction: .down)
        frames = spatialFrames(tree)
        for view in [row1, row2, row3] {
            #expect(approx(frames[view.id]!.height, 200))
            #expect(approx(frames[view.id]!.width, 900))
        }
        #expect(approx(frames[row3.id]!.minY, 400))
    }

    /// Splitting left or up from the first pane also rebalances the whole run.
    @Test func insertingEqualizedLeftAndUp() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.insertingEqualized(view: view2, at: view1, direction: .right)
        tree = try tree.insertingEqualized(view: view3, at: view1, direction: .left)
        let frames = spatialFrames(tree)
        #expect(approx(frames[view3.id]!.minX, 0))
        #expect(approx(frames[view1.id]!.minX, 300))
        #expect(approx(frames[view2.id]!.minX, 600))
        for view in [view1, view2, view3] {
            #expect(approx(frames[view.id]!.width, 300))
        }

        let a = MockView()
        let b = MockView()
        let c = MockView()
        tree = SplitTree<MockView>(view: a)
        tree = try tree.insertingEqualized(view: b, at: a, direction: .up)
        tree = try tree.insertingEqualized(view: c, at: b, direction: .up)
        let rows = spatialFrames(tree)
        for view in [a, b, c] {
            #expect(approx(rows[view.id]!.height, 200))
        }
    }

    /// A parent pane on top and a row of three children below it. Splitting a child to
    /// the right gives the row four equal columns, and the height between the parent and
    /// the row, plus the ratio inside a column that is split top/bottom, are kept.
    @Test func insertingEqualizedKeepsOtherDirectionRatios() throws {
        let parent = MockView()
        let child1 = MockView()
        let child2 = MockView()
        let child2b = MockView()
        let child3 = MockView()
        let child4 = MockView()

        var tree = SplitTree<MockView>(view: parent)
        tree = try tree.inserting(view: child1, at: parent, direction: .down)
        tree = try tree.inserting(view: child2, at: child1, direction: .right)
        tree = try tree.inserting(view: child3, at: child2, direction: .right)
        tree = try tree.inserting(view: child2b, at: child2, direction: .down)
        tree = try tree.replacing(node: tree.root!, with: tree.root!.resizing(to: 0.3))
        let column = tree.root!.node(view: child2)!
        let columnPath = tree.root!.path(to: column)!
        let columnSplit = tree.root!.node(at: .init(path: Array(columnPath.path.dropLast())))!
        tree = try tree.replacing(node: columnSplit, with: columnSplit.resizing(to: 0.25))

        tree = try tree.insertingEqualized(view: child4, at: child3, direction: .right)

        let frames = spatialFrames(tree)
        // The parent keeps 30% of the height and the full width.
        #expect(approx(frames[parent.id]!.height, 180))
        #expect(approx(frames[parent.id]!.width, 900))
        // The row has four equal columns; the split column counts as one.
        for view in [child1, child2, child3, child4] {
            #expect(approx(frames[view.id]!.width, 225))
        }
        #expect(approx(frames[child2b.id]!.width, 225))
        #expect(approx(frames[child4.id]!.minX, 675))
        // The column keeps its 1:3 top/bottom ratio inside the 420pt-high row.
        #expect(approx(frames[child2.id]!.height, 105))
        #expect(approx(frames[child2b.id]!.height, 315))

        guard case .split(let rootSplit) = tree.root else {
            Issue.record("unexpected node type")
            return
        }
        #expect(rootSplit.direction == .vertical)
        #expect(abs(rootSplit.ratio - 0.3) < 0.001)
    }

    /// left | (top / (x | y)) with a 0.7 outer ratio. Splitting y to the right only
    /// rebalances the inner row, because the walk toward the root stops at the
    /// top/bottom split; the outer left/right split keeps its ratio.
    @Test func insertingEqualizedStopsAtOtherDirection() throws {
        let left = MockView()
        let top = MockView()
        let x = MockView()
        let y = MockView()
        let z = MockView()

        var tree = SplitTree<MockView>(view: left)
        tree = try tree.inserting(view: top, at: left, direction: .right)
        tree = try tree.inserting(view: x, at: top, direction: .down)
        tree = try tree.inserting(view: y, at: x, direction: .right)
        tree = try tree.replacing(node: tree.root!, with: tree.root!.resizing(to: 0.7))
        let rightColumn = tree.root!.node(view: top)!
        let rightPath = tree.root!.path(to: rightColumn)!
        let stack = tree.root!.node(at: .init(path: Array(rightPath.path.dropLast())))!
        tree = try tree.replacing(node: stack, with: stack.resizing(to: 0.4))

        tree = try tree.insertingEqualized(view: z, at: y, direction: .right)

        let frames = spatialFrames(tree)
        #expect(approx(frames[left.id]!.width, 630))
        #expect(approx(frames[top.id]!.width, 270))
        #expect(approx(frames[top.id]!.height, 240))
        for view in [x, y, z] {
            #expect(approx(frames[view.id]!.width, 90))
            #expect(approx(frames[view.id]!.height, 360))
        }

        guard case .split(let rootSplit) = tree.root,
              case .split(let rightSplit) = rootSplit.right else {
            Issue.record("unexpected node type")
            return
        }
        #expect(abs(rootSplit.ratio - 0.7) < 0.001)
        #expect(rightSplit.direction == .vertical)
        #expect(abs(rightSplit.ratio - 0.4) < 0.001)
    }

    /// If the split directly above the view is in the other direction, nothing changes.
    @Test func equalizingSegmentsIgnoresOtherDirection() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view2, direction: .right)

        let before = spatialFrames(tree)
        let after = spatialFrames(tree.equalizingSegments(around: view3, along: .vertical))
        for view in [view1, view2, view3] {
            #expect(before[view.id] == after[view.id])
        }

        // A view that is not in the tree leaves it unchanged too.
        let unchanged = spatialFrames(tree.equalizingSegments(around: MockView(), along: .horizontal))
        for view in [view1, view2, view3] {
            #expect(before[view.id] == unchanged[view.id])
        }
    }

    // MARK: - Removing Equalized

    private func hSplit(_ ratio: Double, _ left: SplitTree<MockView>.Node, _ right: SplitTree<MockView>.Node) -> SplitTree<MockView>.Node {
        .split(.init(direction: .horizontal, ratio: ratio, left: left, right: right))
    }

    private func vSplit(_ ratio: Double, _ left: SplitTree<MockView>.Node, _ right: SplitTree<MockView>.Node) -> SplitTree<MockView>.Node {
        .split(.init(direction: .vertical, ratio: ratio, left: left, right: right))
    }

    /// Closing the middle of three equal columns gives 1:1 with removingEqualized, while
    /// plain removing leaves 1:2. The same holds for three equal rows.
    @Test func removingEqualizedMiddleOfThreeGivesHalves() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.insertingEqualized(view: view2, at: view1, direction: .right)
        tree = try tree.insertingEqualized(view: view3, at: view2, direction: .right)

        let plain = spatialFrames(tree.removing(.leaf(view: view2)))
        #expect(approx(plain[view1.id]!.width, 300))
        #expect(approx(plain[view3.id]!.width, 600))

        let frames = spatialFrames(tree.removingEqualized(.leaf(view: view2)))
        #expect(frames[view2.id] == nil)
        #expect(approx(frames[view1.id]!.width, 450))
        #expect(approx(frames[view3.id]!.width, 450))
        #expect(approx(frames[view3.id]!.minX, 450))

        let row1 = MockView()
        let row2 = MockView()
        let row3 = MockView()
        tree = SplitTree<MockView>(view: row1)
        tree = try tree.insertingEqualized(view: row2, at: row1, direction: .down)
        tree = try tree.insertingEqualized(view: row3, at: row2, direction: .down)
        let rows = spatialFrames(tree.removingEqualized(.leaf(view: row2)))
        #expect(approx(rows[row1.id]!.height, 300))
        #expect(approx(rows[row3.id]!.height, 300))
        #expect(approx(rows[row3.id]!.width, 900))
    }

    /// A parent pane on top (30% of the height) and a row of four children below it, the
    /// third of which is split top/bottom at 1:3. Closing the second child gives the row
    /// three equal columns, and the parent/row height and the ratio inside the third
    /// column are kept.
    @Test func removingEqualizedKeepsOtherDirectionRatios() throws {
        let parent = MockView()
        let child1 = MockView()
        let child2 = MockView()
        let child3 = MockView()
        let child3b = MockView()
        let child4 = MockView()

        let row = hSplit(0.25, .leaf(view: child1),
                         hSplit(1.0 / 3.0, .leaf(view: child2),
                                hSplit(0.5, vSplit(0.25, .leaf(view: child3), .leaf(view: child3b)),
                                       .leaf(view: child4))))
        let tree = SplitTree<MockView>(root: vSplit(0.3, .leaf(view: parent), row), zoomed: nil)

        let frames = spatialFrames(tree.removingEqualized(.leaf(view: child2)))
        #expect(frames[child2.id] == nil)
        #expect(approx(frames[parent.id]!.height, 180))
        #expect(approx(frames[parent.id]!.width, 900))
        for view in [child1, child3, child4] {
            #expect(approx(frames[view.id]!.width, 300))
            #expect(approx(frames[view.id]!.minY, 180))
        }
        #expect(approx(frames[child3b.id]!.width, 300))
        #expect(approx(frames[child1.id]!.height, 420))
        #expect(approx(frames[child4.id]!.height, 420))
        #expect(approx(frames[child3.id]!.height, 105))
        #expect(approx(frames[child3b.id]!.height, 315))
        #expect(approx(frames[child3.id]!.minX, 300))
    }

    /// h(A, h(B, C)) with the inner split at 4:1. Closing A moves the inner split to the
    /// root, and since it has the same direction it is rebalanced to 1:1.
    @Test func removingEqualizedRebalancesSameDirectionSibling() throws {
        let a = MockView()
        let b = MockView()
        let c = MockView()
        let tree = SplitTree<MockView>(
            root: hSplit(0.5, .leaf(view: a), hSplit(0.8, .leaf(view: b), .leaf(view: c))),
            zoomed: nil)

        let plain = spatialFrames(tree.removing(.leaf(view: a)))
        #expect(approx(plain[b.id]!.width, 720))

        let frames = spatialFrames(tree.removingEqualized(.leaf(view: a)))
        #expect(frames[a.id] == nil)
        #expect(approx(frames[b.id]!.width, 450))
        #expect(approx(frames[c.id]!.width, 450))
        #expect(approx(frames[c.id]!.minX, 450))
    }

    /// h(X, h(A, v(B, C))) with the outer split at 1:4. Closing A puts v(B, C) next to X,
    /// and X and that column get half each while the 3:7 ratio inside the column is kept.
    @Test func removingEqualizedWithOtherDirectionSibling() throws {
        let x = MockView()
        let a = MockView()
        let b = MockView()
        let c = MockView()
        let tree = SplitTree<MockView>(
            root: hSplit(0.2, .leaf(view: x),
                         hSplit(0.5, .leaf(view: a), vSplit(0.3, .leaf(view: b), .leaf(view: c)))),
            zoomed: nil)

        let frames = spatialFrames(tree.removingEqualized(.leaf(view: a)))
        #expect(approx(frames[x.id]!.width, 450))
        #expect(approx(frames[b.id]!.width, 450))
        #expect(approx(frames[b.id]!.minX, 450))
        #expect(approx(frames[b.id]!.height, 180))
        #expect(approx(frames[c.id]!.height, 420))
    }

    /// v(P, h(c1, v(c2, h(g2, g3)))) with P at 30%, c2 at 40% of its column and g2:g3 at
    /// 1:3. Closing c1 puts v(c2, ...) directly under the vertical root, so P, c2 and the
    /// g row join one vertical run and get a third of the height each. The 1:3 ratio of
    /// the horizontal split inside that run is kept.
    @Test func removingEqualizedRebalancesMergedOtherDirectionRun() throws {
        let p = MockView()
        let c1 = MockView()
        let c2 = MockView()
        let g2 = MockView()
        let g3 = MockView()
        let tree = SplitTree<MockView>(
            root: vSplit(0.3, .leaf(view: p),
                         hSplit(0.5, .leaf(view: c1),
                                vSplit(0.4, .leaf(view: c2),
                                       hSplit(0.25, .leaf(view: g2), .leaf(view: g3))))),
            zoomed: nil)

        let frames = spatialFrames(tree.removingEqualized(.leaf(view: c1)))
        #expect(frames[c1.id] == nil)
        #expect(approx(frames[p.id]!.height, 200))
        #expect(approx(frames[c2.id]!.height, 200))
        #expect(approx(frames[c2.id]!.minY, 200))
        #expect(approx(frames[g2.id]!.height, 200))
        #expect(approx(frames[g2.id]!.minY, 400))
        #expect(approx(frames[c2.id]!.width, 900))
        #expect(approx(frames[g2.id]!.width, 225))
        #expect(approx(frames[g3.id]!.width, 675))

        // The same in the other direction: h(A, v(B, h(C, D))) minus B gives 1:1:1 columns.
        let a = MockView()
        let b = MockView()
        let c = MockView()
        let d = MockView()
        let columns = SplitTree<MockView>(
            root: hSplit(0.5, .leaf(view: a),
                         vSplit(0.5, .leaf(view: b), hSplit(0.5, .leaf(view: c), .leaf(view: d)))),
            zoomed: nil)
        let columnFrames = spatialFrames(columns.removingEqualized(.leaf(view: b)))
        for view in [a, c, d] {
            #expect(approx(columnFrames[view.id]!.width, 300))
        }
        #expect(approx(columnFrames[d.id]!.minX, 600))
    }

    /// When the sibling is a split in the other direction but does not join a run in that
    /// direction (it ends up at the root, or under a split in the closed pane's direction),
    /// the ratio inside the sibling is kept.
    @Test func removingEqualizedKeepsUnmergedSiblingRatios() throws {
        let a = MockView()
        let b = MockView()
        let c = MockView()
        let atRoot = SplitTree<MockView>(
            root: hSplit(0.5, .leaf(view: a), vSplit(0.3, .leaf(view: b), .leaf(view: c))),
            zoomed: nil)
        let rootFrames = spatialFrames(atRoot.removingEqualized(.leaf(view: a)))
        #expect(approx(rootFrames[b.id]!.height, 180))
        #expect(approx(rootFrames[c.id]!.height, 420))

        let x = MockView()
        let underSame = SplitTree<MockView>(
            root: vSplit(0.6, .leaf(view: x),
                         hSplit(0.2, .leaf(view: MockView()),
                                hSplit(0.5, .leaf(view: a), vSplit(0.3, .leaf(view: b), .leaf(view: c))))),
            zoomed: nil)
        let underFrames = spatialFrames(underSame.removingEqualized(.leaf(view: a)))
        #expect(approx(underFrames[x.id]!.height, 360))
        #expect(approx(underFrames[b.id]!.height, 240 * 0.3))
        #expect(approx(underFrames[c.id]!.height, 240 * 0.7))
        #expect(approx(underFrames[b.id]!.width, 450))
    }

    /// Closing a whole column (a vertical split) out of three equal columns gives the
    /// remaining two columns half each.
    @Test func removingEqualizedSplitNode() throws {
        let a = MockView()
        let b = MockView()
        let c = MockView()
        let d = MockView()
        let column = vSplit(0.5, .leaf(view: b), .leaf(view: c))
        let tree = SplitTree<MockView>(
            root: hSplit(1.0 / 3.0, .leaf(view: a), hSplit(0.5, column, .leaf(view: d))),
            zoomed: nil)

        let result = tree.removingEqualized(column)
        let frames = spatialFrames(result)
        #expect(frames[b.id] == nil)
        #expect(frames[c.id] == nil)
        #expect(approx(frames[a.id]!.width, 450))
        #expect(approx(frames[d.id]!.width, 450))
    }

    /// Two panes down to one, the root itself, and a node that is not in the tree behave
    /// like plain removing.
    @Test func removingEqualizedEdgeCases() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let single = tree.removingEqualized(.leaf(view: view1))
        #expect(!single.isSplit)
        #expect(single.root == .leaf(view: view2))

        let empty = single.removingEqualized(.leaf(view: view2))
        #expect(empty.isEmpty)

        let unchanged = tree.removingEqualized(.leaf(view: MockView()))
        #expect(unchanged.root == tree.root)
    }

    /// The zoomed pane stays zoomed when another pane is closed and the tree is still
    /// split, and the zoom is cleared when the zoomed pane itself is closed.
    @Test func removingEqualizedFollowsZoomRules() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.insertingEqualized(view: view2, at: view1, direction: .right)
        tree = try tree.insertingEqualized(view: view3, at: view2, direction: .right)

        let zoomedTree = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: view2))
        let kept = zoomedTree.removingEqualized(.leaf(view: view1))
        #expect(kept.zoomed == .leaf(view: view2))
        #expect(kept.isZoomed)

        let cleared = zoomedTree.removingEqualized(.leaf(view: view2))
        #expect(cleared.zoomed == nil)
        #expect(!cleared.isZoomed)
    }

    // MARK: - Resizing

    @Test(arguments: [
        // (resizeDirection, insertDirection, bounds, pixels, expectedRatio)
        (SplitTree<MockView>.Spatial.Direction.right, SplitTree<MockView>.NewDirection.right,
         CGRect(x: 0, y: 0, width: 1000, height: 500), UInt16(100), 0.6),
        (.left, .right,
         CGRect(x: 0, y: 0, width: 1000, height: 500), UInt16(50), 0.45),
        (.down, .down,
         CGRect(x: 0, y: 0, width: 500, height: 1000), UInt16(200), 0.7),
        (.up, .down,
         CGRect(x: 0, y: 0, width: 500, height: 1000), UInt16(50), 0.45),
    ])
    func resizingAdjustsRatio(
        resizeDirection: SplitTree<MockView>.Spatial.Direction,
        insertDirection: SplitTree<MockView>.NewDirection,
        bounds: CGRect,
        pixels: UInt16,
        expectedRatio: Double
    ) throws {
        let view1 = MockView()
        let view2 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: insertDirection)

        let resized = try tree.resizing(node: .leaf(view: view1), by: pixels, in: resizeDirection, with: bounds)

        guard case .split(let s) = resized.root else {
            Issue.record("unexpected node type")
            return
        }
        #expect(abs(s.ratio - expectedRatio) < 0.001)
    }

    // MARK: - Codable

    @Test func encodingAndDecodingPreservesTree() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let data = try JSONEncoder().encode(tree)
        let decoded = try JSONDecoder().decode(SplitTree<MockView>.self, from: data)
        #expect(decoded.find(id: view1.id) != nil)
        #expect(decoded.find(id: view2.id) != nil)
        #expect(decoded.isSplit)
    }

    @Test func encodingAndDecodingPreservesZoomedPath() throws {
        let (tree, _, view2) = try makeHorizontalSplit()
        let treeWithZoomed = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: view2))

        let data = try JSONEncoder().encode(treeWithZoomed)
        let decoded = try JSONDecoder().decode(SplitTree<MockView>.self, from: data)

        #expect(decoded.zoomed != nil)
        if case .leaf(let zoomedView) = decoded.zoomed! {
            #expect(zoomedView.id == view2.id)
        } else {
            Issue.record("unexpected node type")
        }
    }

    // MARK: - Zooming

    @Test func nonSplitTreeCannotBeZoomed() {
        let view = MockView()
        let tree = SplitTree<MockView>(root: .leaf(view: view), zoomed: .leaf(view: view))
        #expect(tree.zoomed == nil)
        #expect(!tree.isZoomed)
    }

    @Test func zoomedNodeMustExistInTree() throws {
        let (tree, _, _) = try makeHorizontalSplit()
        let outsideView = MockView()
        let treeWithZoomed = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: outsideView))
        #expect(treeWithZoomed.zoomed == nil)
        #expect(!treeWithZoomed.isZoomed)
    }

    @Test func removingSiblingClearsZoomWhenNoLongerSplit() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let treeWithZoomed = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: view2))
        #expect(treeWithZoomed.zoomed != nil)
        #expect(treeWithZoomed.isZoomed)

        let remaining = treeWithZoomed.removing(.leaf(view: view1))
        #expect(!remaining.isSplit)
        #expect(remaining.zoomed == nil)
        #expect(!remaining.isZoomed)
    }

    @Test func removingZoomedNodeClearsZoom() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let treeWithZoomed = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: view2))
        let remaining = treeWithZoomed.removing(.leaf(view: view2))
        #expect(remaining.zoomed == nil)
        #expect(!remaining.isZoomed)
    }

    @Test func removingSiblingPreservesZoomIfStillSplit() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view2, direction: .right)

        let treeWithZoomed = SplitTree<MockView>(root: tree.root, zoomed: .leaf(view: view2))
        #expect(treeWithZoomed.zoomed != nil)
        #expect(treeWithZoomed.isZoomed)

        // Removing view1 leaves view2 and view3, which is still split
        let remaining = treeWithZoomed.removing(.leaf(view: view1))
        #expect(remaining.isSplit)
        #expect(remaining.zoomed != nil)
        #expect(remaining.isZoomed)

        // Removing view3 leaves only view2, so it's no longer split
        let finalTree = remaining.removing(.leaf(view: view3))
        #expect(!finalTree.isSplit)
        #expect(finalTree.zoomed == nil)
        #expect(!finalTree.isZoomed)
    }

    // MARK: - Collection Conformance

    @Test func treeIteratesLeavesInOrder() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view2, direction: .right)

        #expect(tree.startIndex == 0)
        #expect(tree.endIndex == 3)
        #expect(tree.index(after: 0) == 1)

        #expect(tree[0] === view1)
        #expect(tree[1] === view2)
        #expect(tree[2] === view3)

        var ids: [UUID] = []
        for view in tree {
            ids.append(view.id)
        }
        #expect(ids == [view1.id, view2.id, view3.id])
    }

    @Test func emptyTreeCollectionProperties() {
        let tree = SplitTree<MockView>()

        #expect(tree.startIndex == 0)
        #expect(tree.endIndex == 0)

        var count = 0
        for _ in tree {
            count += 1
        }
        #expect(count == 0)
    }

    // MARK: - Structural Identity

    @Test func structuralIdentityIsReflexive() throws {
        let (tree, _, _) = try makeHorizontalSplit()
        #expect(tree.structuralIdentity == tree.structuralIdentity)
    }

    @Test func structuralIdentityComparesShapeNotRatio() throws {
        let (tree, view1, _) = try makeHorizontalSplit()

        let bounds = CGRect(x: 0, y: 0, width: 1000, height: 500)
        let resized = try tree.resizing(node: .leaf(view: view1), by: 100, in: .right, with: bounds)
        #expect(tree.structuralIdentity == resized.structuralIdentity)
    }

    @Test func structuralIdentityForDifferentStructures() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)

        let expanded = try tree.inserting(view: view3, at: view2, direction: .down)
        #expect(tree.structuralIdentity != expanded.structuralIdentity)
    }

    @Test func structuralIdentityIdentifiesDifferentOrdersShapes() throws {
        let (tree, _, _) = try makeHorizontalSplit()

        let (otherTree, _, _) = try makeHorizontalSplit()
        #expect(tree.structuralIdentity != otherTree.structuralIdentity)
    }

    // MARK: - View Bounds

    @Test func viewBoundsReturnsLeafViewSize() {
        let view1 = MockView()
        view1.frame = NSRect(x: 0, y: 0, width: 500, height: 300)
        let tree = SplitTree<MockView>(view: view1)

        let bounds = tree.viewBounds()
        #expect(bounds.width == 500)
        #expect(bounds.height == 300)
    }

    @Test func viewBoundsReturnsZeroForEmptyTree() {
        let tree = SplitTree<MockView>()
        let bounds = tree.viewBounds()

        #expect(bounds.width == 0)
        #expect(bounds.height == 0)
    }

    @Test func viewBoundsHorizontalSplit() throws {
        let view1 = MockView()
        let view2 = MockView()
        view1.frame = NSRect(x: 0, y: 0, width: 400, height: 300)
        view2.frame = NSRect(x: 0, y: 0, width: 200, height: 500)
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)

        let bounds = tree.viewBounds()
        #expect(bounds.width == 600)
        #expect(bounds.height == 500)
    }

    @Test func viewBoundsVerticalSplit() throws {
        let view1 = MockView()
        let view2 = MockView()
        view1.frame = NSRect(x: 0, y: 0, width: 300, height: 200)
        view2.frame = NSRect(x: 0, y: 0, width: 500, height: 400)
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .down)

        let bounds = tree.viewBounds()
        #expect(bounds.width == 500)
        #expect(bounds.height == 600)
    }

    // MARK: - Node

    @Test func nodeFindsLeaf() {
        let view1 = MockView()
        let tree = SplitTree<MockView>(view: view1)

        let node = tree.root?.node(view: view1)
        #expect(node != nil)
        #expect(node == .leaf(view: view1))
    }

    @Test func nodeFindsLeavesInSplitTree() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()

        #expect(tree.root?.node(view: view1) == .leaf(view: view1))
        #expect(tree.root?.node(view: view2) == .leaf(view: view2))
    }

    @Test func nodeReturnsNilForMissingView() {
        let view1 = MockView()
        let view2 = MockView()

        let tree = SplitTree<MockView>(view: view1)
        #expect(tree.root?.node(view: view2) == nil)
    }

    @Test func resizingUpdatesRatio() throws {
        let (tree, _, _) = try makeHorizontalSplit()

        guard case .split(let s) = tree.root else {
            Issue.record("unexpected node type")
            return
        }

        let resized = SplitTree<MockView>.Node.split(s).resizing(to: 0.7)
        guard case .split(let resizedSplit) = resized else {
            Issue.record("unexpected node type")
            return
        }
        #expect(abs(resizedSplit.ratio - 0.7) < 0.001)
    }

    @Test func resizingLeavesLeafUnchanged() {
        let view1 = MockView()
        let tree = SplitTree<MockView>(view: view1)

        guard let root = tree.root else {
            Issue.record("expected non-empty tree")
            return
        }
        let resized = root.resizing(to: 0.7)
        #expect(resized == root)
    }

    // MARK: - Spatial

    @Test(arguments: [
        (SplitTree<MockView>.Spatial.Direction.left, SplitTree<MockView>.NewDirection.right),
        (.right, .right),
        (.up, .down),
        (.down, .down),
    ])
    func doesBorderEdge(
        side: SplitTree<MockView>.Spatial.Direction,
        insertDirection: SplitTree<MockView>.NewDirection
    ) throws {
        let view1 = MockView()
        let view2 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: insertDirection)

        let spatial = tree.root!.spatial(within: CGSize(width: 1000, height: 500))

        // view1 borders left/up; view2 borders right/down
        let (borderView, nonBorderView): (MockView, MockView) =
            (side == .right || side == .down) ? (view2, view1) : (view1, view2)
        #expect(spatial.doesBorder(side: side, from: .leaf(view: borderView)))
        #expect(!spatial.doesBorder(side: side, from: .leaf(view: nonBorderView)))
    }

    // MARK: - Calculate View Bounds

    @Test func calculatesViewBoundsForSingleLeaf() {
        let view1 = MockView()
        let tree = SplitTree<MockView>(view: view1)

        guard let root = tree.root else {
            Issue.record("expected non-empty tree")
            return
        }

        let bounds = CGRect(x: 0, y: 0, width: 1000, height: 500)
        let result = root.calculateViewBounds(in: bounds)
        #expect(result.count == 1)
        #expect(result[0].view === view1)
        #expect(result[0].bounds == bounds)
    }

    @Test func calculatesViewBoundsHorizontalSplit() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()

        guard let root = tree.root else {
            Issue.record("expected non-empty tree")
            return
        }

        let bounds = CGRect(x: 0, y: 0, width: 1000, height: 500)
        let result = root.calculateViewBounds(in: bounds)
        #expect(result.count == 2)

        let leftBounds = result.first { $0.view === view1 }!.bounds
        let rightBounds = result.first { $0.view === view2 }!.bounds
        #expect(leftBounds == CGRect(x: 0, y: 0, width: 500, height: 500))
        #expect(rightBounds == CGRect(x: 500, y: 0, width: 500, height: 500))
    }

    @Test func calculatesViewBoundsVerticalSplit() throws {
        let view1 = MockView()
        let view2 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .down)

        guard let root = tree.root else {
            Issue.record("expected non-empty tree")
            return
        }

        let bounds = CGRect(x: 0, y: 0, width: 500, height: 1000)
        let result = root.calculateViewBounds(in: bounds)
        #expect(result.count == 2)

        let topBounds = result.first { $0.view === view1 }!.bounds
        let bottomBounds = result.first { $0.view === view2 }!.bounds
        #expect(topBounds == CGRect(x: 0, y: 500, width: 500, height: 500))
        #expect(bottomBounds == CGRect(x: 0, y: 0, width: 500, height: 500))
    }

    @Test func calculateViewBoundsCustomRatio() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()

        guard case .split(let s) = tree.root else {
            Issue.record("unexpected node type")
            return
        }

        let resizedRoot = SplitTree<MockView>.Node.split(s).resizing(to: 0.3)
        let container = CGRect(x: 0, y: 0, width: 1000, height: 400)
        let result = resizedRoot.calculateViewBounds(in: container)
        #expect(result.count == 2)

        let leftBounds = result.first { $0.view === view1 }!.bounds
        let rightBounds = result.first { $0.view === view2 }!.bounds
        #expect(leftBounds.width == 300)   // 0.3 * 1000
        #expect(rightBounds.width == 700)   // 0.7 * 1000
        #expect(rightBounds.minX == 300)
    }

    @Test func calculateViewBoundsGrid() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        let view4 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view1, direction: .down)
        tree = try tree.inserting(view: view4, at: view2, direction: .down)
        guard let root = tree.root else {
            Issue.record("expected non-empty tree")
            return
        }
        let container = CGRect(x: 0, y: 0, width: 1000, height: 800)
        let result = root.calculateViewBounds(in: container)
        #expect(result.count == 4)

        let b1 = result.first { $0.view === view1 }!.bounds
        let b2 = result.first { $0.view === view2 }!.bounds
        let b3 = result.first { $0.view === view3 }!.bounds
        let b4 = result.first { $0.view === view4 }!.bounds
        #expect(b1 == CGRect(x: 0, y: 400, width: 500, height: 400))   // top-left
        #expect(b2 == CGRect(x: 500, y: 400, width: 500, height: 400)) // top-right
        #expect(b3 == CGRect(x: 0, y: 0, width: 500, height: 400))     // bottom-left
        #expect(b4 == CGRect(x: 500, y: 0, width: 500, height: 400))   // bottom-right
    }

    @Test(arguments: [
        (SplitTree<MockView>.Spatial.Direction.right, SplitTree<MockView>.NewDirection.right),
        (.left, .right),
        (.down, .down),
        (.up, .down),
    ])
    func slotsFromNode(
        direction: SplitTree<MockView>.Spatial.Direction,
        insertDirection: SplitTree<MockView>.NewDirection
    ) throws {
        let view1 = MockView()
        let view2 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: insertDirection)

        let spatial = tree.root!.spatial(within: CGSize(width: 1000, height: 500))

        // look from view1 toward view2 for right/down, from view2 toward view1 for left/up
        let (fromView, expectedView): (MockView, MockView) =
            (direction == .right || direction == .down) ? (view1, view2) : (view2, view1)
        let slots = spatial.slots(in: direction, from: .leaf(view: fromView))
        #expect(slots.count == 1)
        #expect(slots[0].node == .leaf(view: expectedView))
    }

    @Test func slotsGridFromTopLeft() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        let view4 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view1, direction: .down)
        tree = try tree.inserting(view: view4, at: view2, direction: .down)
        let spatial = tree.root!.spatial(within: CGSize(width: 1000, height: 800))
        let rightSlots = spatial.slots(in: .right, from: .leaf(view: view1))
        let downSlots = spatial.slots(in: .down, from: .leaf(view: view1))
        // slots() returns both split nodes and leaves; split nodes can tie on distance
        #expect(rightSlots.contains { $0.node == .leaf(view: view2) })
        #expect(downSlots.contains { $0.node == .leaf(view: view3) })
    }

    @Test func slotsGridFromBottomRight() throws {
        let view1 = MockView()
        let view2 = MockView()
        let view3 = MockView()
        let view4 = MockView()
        var tree = SplitTree<MockView>(view: view1)
        tree = try tree.inserting(view: view2, at: view1, direction: .right)
        tree = try tree.inserting(view: view3, at: view1, direction: .down)
        tree = try tree.inserting(view: view4, at: view2, direction: .down)
        let spatial = tree.root!.spatial(within: CGSize(width: 1000, height: 800))
        let leftSlots = spatial.slots(in: .left, from: .leaf(view: view4))
        let upSlots = spatial.slots(in: .up, from: .leaf(view: view4))
        #expect(leftSlots.contains { $0.node == .leaf(view: view3) })
        #expect(upSlots.contains { $0.node == .leaf(view: view2) })
    }

    @Test func slotsReturnsEmptyWhenNoNodesInDirection() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()

        let spatial = tree.root!.spatial(within: CGSize(width: 1000, height: 500))
        #expect(spatial.slots(in: .left, from: .leaf(view: view1)).isEmpty)
        #expect(spatial.slots(in: .right, from: .leaf(view: view2)).isEmpty)
        #expect(spatial.slots(in: .up, from: .leaf(view: view1)).isEmpty)
        #expect(spatial.slots(in: .down, from: .leaf(view: view2)).isEmpty)
    }

    // Set/Dictionary usage is the only path that exercises StructuralIdentity.hash(into:)
    @Test func structuralIdentityHashableBehavior() throws {
        let (tree, _, _) = try makeHorizontalSplit()
        let id = tree.structuralIdentity

        #expect(id == id)

        var seen: Set<SplitTree<MockView>.StructuralIdentity> = []
        seen.insert(id)
        seen.insert(id)
        #expect(seen.count == 1)

        var cache: [SplitTree<MockView>.StructuralIdentity: String] = [:]
        cache[id] = "two-pane"
        #expect(cache[id] == "two-pane")
    }

    @Test func nodeStructuralIdentityInSet() throws {
        let (tree, _, _) = try makeHorizontalSplit()

        guard case .split(let s) = tree.root else {
            Issue.record("unexpected node type")
            return
        }

        var nodeIds: Set<SplitTree<MockView>.Node.StructuralIdentity> = []
        nodeIds.insert(tree.root!.structuralIdentity)
        nodeIds.insert(s.left.structuralIdentity)
        nodeIds.insert(s.right.structuralIdentity)
        #expect(nodeIds.count == 3)
    }

    @Test func nodeStructuralIdentityDistinguishesLeaves() throws {
        let (tree, _, _) = try makeHorizontalSplit()

        guard case .split(let s) = tree.root else {
            Issue.record("unexpected node type")
            return
        }

        var nodeIds: Set<SplitTree<MockView>.Node.StructuralIdentity> = []
        nodeIds.insert(s.left.structuralIdentity)
        nodeIds.insert(s.right.structuralIdentity)
        #expect(nodeIds.count == 2)
    }
}

// MARK: - inserting(view:at:spanning:direction:) (Specter: AppleScript `split ... spanning`)

extension SplitTreeTests {
    /// sotsuron (2026-12-09): root over a row of children; launch has two grandchildren
    /// below it. A sibling split to the right of launch's whole column is full height of
    /// that column, and the grandchildren stay inside launch's column.
    @Test func insertingSpanningPutsSiblingNextToTheWholeColumn() throws {
        let root = MockView(), launch = MockView(), rebrand = MockView(), legal = MockView(), lp = MockView()
        var tree = SplitTree<MockView>(view: root)
        tree = try tree.insertingEqualized(view: launch, at: root, direction: .down)
        tree = try tree.insertingEqualized(view: rebrand, at: launch, direction: .down)
        tree = try tree.insertingEqualized(view: legal, at: rebrand, direction: .right)
        tree = try tree.insertingEqualized(view: lp, at: launch, spanning: [rebrand, legal], direction: .right)

        let frames = layout(tree)
        // lp spans launch's whole column: launch and the grandchildren below it
        // (compared as a union, so it does not depend on which way y grows)
        let column = frames[launch.id]!.union(frames[rebrand.id]!).union(frames[legal.id]!)
        #expect(approx(frames[lp.id]!.minY, column.minY))
        #expect(approx(frames[lp.id]!.maxY, column.maxY))
        #expect(approx(frames[lp.id]!.height, column.height))
        #expect(approx(frames[lp.id]!.minX, frames[launch.id]!.maxX))
        // the grandchildren stay within launch's column
        #expect(approx(frames[rebrand.id]!.minX, frames[launch.id]!.minX))
        #expect(approx(frames[legal.id]!.maxX, frames[launch.id]!.maxX))
        // root still spans the whole width
        #expect(approx(frames[root.id]!.width, 900))
    }

    /// Making the grandchildren before or after the siblings gives the same layout.
    @Test func insertingSpanningGivesTheSameLayoutInEitherOrder() throws {
        func build(grandchildrenFirst: Bool) throws -> [CGRect] {
            let v = (0..<6).map { _ in MockView() } // root, launch, lp, drive, rebrand, legal
            var tree = SplitTree<MockView>(view: v[0])
            tree = try tree.insertingEqualized(view: v[1], at: v[0], direction: .down)
            func grandchildren() throws {
                tree = try tree.insertingEqualized(view: v[4], at: v[1], spanning: [], direction: .down)
                tree = try tree.insertingEqualized(view: v[5], at: v[4], spanning: [], direction: .right)
            }
            if grandchildrenFirst { try grandchildren() }
            let launchColumn = grandchildrenFirst ? [v[4], v[5]] : []
            tree = try tree.insertingEqualized(view: v[2], at: v[1], spanning: launchColumn, direction: .right)
            tree = try tree.insertingEqualized(view: v[3], at: v[2], spanning: [], direction: .right)
            if !grandchildrenFirst { try grandchildren() }
            tree = tree.equalized() // equalize_splits
            let frames = layout(tree)
            return v.map { frames[$0.id]! }
        }
        let a = try build(grandchildrenFirst: true)
        let b = try build(grandchildrenFirst: false)
        for (x, y) in zip(a, b) {
            #expect(approx(x.minX, y.minX) && approx(x.minY, y.minY) && approx(x.width, y.width) && approx(x.height, y.height))
        }
    }

    @Test func insertingSpanningWithNothingElseIsAPlainSplit() throws {
        let (tree, view1, _) = try makeHorizontalSplit()
        let new1 = MockView(), new2 = MockView(), elsewhere = MockView()
        let plain = try tree.insertingEqualized(view: new1, at: view1, direction: .down)
        let spanned = try tree.insertingEqualized(view: new2, at: view1, spanning: [view1, elsewhere], direction: .down)
        #expect(layout(plain)[new1.id] == layout(spanned)[new2.id])
    }

    @Test func insertingSpanningThrowsWhenTheAnchorIsMissing() throws {
        let (tree, view1, _) = try makeHorizontalSplit()
        do {
            _ = try tree.inserting(view: MockView(), at: MockView(), spanning: [view1], direction: .right)
            Issue.record("expected inserting(spanning:) to throw when the anchor is not in the tree")
        } catch {
            #expect(error is SplitTree<MockView>.SplitError)
        }
    }

    /// The span covers the whole tree: the new view goes at the edge of the whole tree.
    @Test func insertingSpanningTheWholeTreeSplitsAtTheRoot() throws {
        let (tree, view1, view2) = try makeHorizontalSplit()
        let newView = MockView()
        let result = try tree.inserting(view: newView, at: view1, spanning: [view2], direction: .down)
        guard case .split(let s) = result.root else { Issue.record("expected a split root"); return }
        #expect(s.direction == .vertical)
        #expect(s.right == .leaf(view: newView))
        #expect(s.left == tree.root!)
    }
}
