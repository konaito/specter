//! OSC 7501 Program Status Protocol, revision 0.4. Written by the termio
//! thread and read by the apprt, both under the renderer state mutex.

const std = @import("std");
const Allocator = std.mem.Allocator;
const osc = @import("../terminal/osc.zig");
const parser = osc.program_status;
const lib = @import("../lib/main.zig");

pub const max_records = 256;

pub const State = enum(c_int) {
    idle,
    working,
    done,
    blocked,
    @"error",

    test "ghostty.h ProgramStatus.State" {
        try lib.checkGhosttyHEnum(State, "GHOSTTY_PROGRAM_STATUS_");
    }
};

pub const Kind = enum(c_int) {
    none,
    permission,
    question,
    auth,

    test "ghostty.h ProgramStatus.Kind" {
        try lib.checkGhosttyHEnum(Kind, "GHOSTTY_PROGRAM_STATUS_KIND_");
    }
};

/// Every slice points into the store and is only valid until the store changes.
pub const Entry = struct {
    id: []const u8,
    name: []const u8,
    depth: u8,
    placeholder: bool,
    chosen: bool,
    state: State,
    kind: Kind,
    progress: ?u8,
    app: ?[]const u8,
    title: ?[]const u8,
    msg: ?[]const u8,
};

const Record = struct {
    buf: []u8,
    id: []const u8,
    state: State,
    kind: Kind,
    progress: ?u8,
    app: ?[]const u8,
    title: ?[]const u8,
    msg: ?[]const u8,

    fn init(
        alloc: Allocator,
        id: []const u8,
        state: State,
        report: parser.Report,
    ) Allocator.Error!Record {
        var title_buf: [parser.max_title_bytes]u8 = undefined;
        var title_writer: std.Io.Writer = .fixed(&title_buf);
        report.writeText(.title, &title_writer) catch {};
        const title = title_writer.buffered();

        var msg_buf: [parser.max_msg_bytes]u8 = undefined;
        var msg_writer: std.Io.Writer = .fixed(&msg_buf);
        report.writeText(.msg, &msg_writer) catch {};
        const msg = msg_writer.buffered();

        const app = report.readOption(.app);
        const app_len = if (app) |v| v.len else 0;

        const buf = try alloc.alloc(u8, id.len + app_len + title.len + msg.len);
        var rest = buf;
        const id_copy = take(&rest, id);
        const app_copy = if (app) |v| take(&rest, v) else null;
        const title_copy = if (report.readOption(.title) != null) take(&rest, title) else null;
        const msg_copy = if (report.readOption(.msg) != null) take(&rest, msg) else null;

        return .{
            .buf = buf,
            .id = id_copy,
            .state = state,
            .kind = if (report.readOption(.kind)) |k| switch (k) {
                .permission => .permission,
                .question => .question,
                .auth => .auth,
            } else .none,
            .progress = report.readOption(.progress),
            .app = app_copy,
            .title = title_copy,
            .msg = msg_copy,
        };
    }

    fn take(rest: *[]u8, value: []const u8) []const u8 {
        const dst = rest.*[0..value.len];
        @memcpy(dst, value);
        rest.* = rest.*[value.len..];
        return dst;
    }

    fn deinit(self: *Record, alloc: Allocator) void {
        alloc.free(self.buf);
    }

    fn depth(self: *const Record) u8 {
        return idDepth(self.id);
    }
};

pub const ProgramStatus = struct {
    records: std.ArrayList(Record) = .empty,

    pub fn deinit(self: *ProgramStatus, alloc: Allocator) void {
        for (self.records.items) |*r| r.deinit(alloc);
        self.records.deinit(alloc);
    }

    pub fn apply(
        self: *ProgramStatus,
        alloc: Allocator,
        report: parser.Report,
    ) Allocator.Error!bool {
        const id = report.readOption(.id) orelse "";
        const state: State = switch (report.state) {
            .clear => return self.clear(alloc, id),
            .idle => .idle,
            .working => .working,
            .done => .done,
            .blocked => .blocked,
            .@"error" => .@"error",
        };

        if (self.find(id) == null and self.records.items.len >= max_records) return false;

        var record: Record = try .init(alloc, id, state, report);
        if (self.find(id)) |i| {
            self.records.items[i].deinit(alloc);
            self.records.items[i] = record;
            return true;
        }

        self.records.append(alloc, record) catch |err| {
            record.deinit(alloc);
            return err;
        };
        return true;
    }

    pub fn clearAll(self: *ProgramStatus, alloc: Allocator) bool {
        return self.clear(alloc, "");
    }

    pub fn clearActive(self: *ProgramStatus, alloc: Allocator) bool {
        return self.removeWhere(alloc, {}, struct {
            fn f(_: void, r: *const Record) bool {
                return r.state == .working or r.state == .blocked;
            }
        }.f);
    }

    pub fn isEmpty(self: *const ProgramStatus) bool {
        return self.records.items.len == 0;
    }

    pub fn forEach(
        self: *const ProgramStatus,
        context: anytype,
        comptime visit: fn (@TypeOf(context), Entry) void,
    ) void {
        const records = self.records.items;
        if (records.len == 0) return;

        var order_buf: [max_records]u16 = undefined;
        const order = order_buf[0..records.len];
        for (order, 0..) |*o, i| o.* = @intCast(i);
        std.mem.sortUnstable(u16, order, @as([]const Record, records), struct {
            fn lessThan(rs: []const Record, a: u16, b: u16) bool {
                return idLessThan(rs[a].id, rs[b].id);
            }
        }.lessThan);

        const chosen = self.chosenIndex();

        var open: [parser.max_id_depth + 1][]const u8 = undefined;
        var apps: [parser.max_id_depth + 1]?[]const u8 = undefined;
        var open_len: usize = 0;

        if (records[order[0]].id.len != 0) {
            visit(context, placeholder("", 0, null));
            open[0] = "";
            apps[0] = null;
            open_len = 1;
        }

        for (order) |index| {
            const r = &records[index];
            const d = r.depth();

            var k: u8 = 1;
            while (k < d) : (k += 1) {
                const prefix = idPrefix(r.id, k);
                if (k < open_len and std.mem.eql(u8, open[k], prefix)) continue;
                visit(context, placeholder(prefix, k, apps[k - 1]));
                open[k] = prefix;
                apps[k] = apps[k - 1];
                open_len = k + 1;
            }

            const app = r.app orelse if (d > 0) apps[d - 1] else null;
            visit(context, .{
                .id = r.id,
                .name = idName(r.id),
                .depth = d,
                .placeholder = false,
                .chosen = chosen == index,
                .state = r.state,
                .kind = r.kind,
                .progress = r.progress,
                .app = app,
                .title = r.title,
                .msg = r.msg,
            });
            open[d] = r.id;
            apps[d] = app;
            open_len = @as(usize, d) + 1;
        }
    }

    fn placeholder(id: []const u8, depth: u8, app: ?[]const u8) Entry {
        return .{
            .id = id,
            .name = idName(id),
            .depth = depth,
            .placeholder = true,
            .chosen = false,
            .state = .idle,
            .kind = .none,
            .progress = null,
            .app = app,
            .title = null,
            .msg = null,
        };
    }

    fn chosenIndex(self: *const ProgramStatus) ?usize {
        var best: ?usize = null;
        for (self.records.items, 0..) |*r, i| {
            const b = best orelse {
                best = i;
                continue;
            };
            const cur = &self.records.items[b];
            if (rank(r.state) > rank(cur.state) or
                (rank(r.state) == rank(cur.state) and r.depth() < cur.depth()))
            {
                best = i;
            }
        }
        return best;
    }

    fn rank(state: State) u8 {
        return switch (state) {
            .idle => 0,
            .done => 1,
            .working => 2,
            .@"error" => 3,
            .blocked => 4,
        };
    }

    fn find(self: *const ProgramStatus, id: []const u8) ?usize {
        for (self.records.items, 0..) |r, i| {
            if (std.mem.eql(u8, r.id, id)) return i;
        }
        return null;
    }

    fn clear(self: *ProgramStatus, alloc: Allocator, id: []const u8) bool {
        return self.removeWhere(alloc, id, struct {
            fn f(target: []const u8, r: *const Record) bool {
                return target.len == 0 or isSelfOrDescendant(r.id, target);
            }
        }.f);
    }

    fn removeWhere(
        self: *ProgramStatus,
        alloc: Allocator,
        context: anytype,
        comptime pred: fn (@TypeOf(context), *const Record) bool,
    ) bool {
        var changed = false;
        var i: usize = 0;
        while (i < self.records.items.len) {
            if (pred(context, &self.records.items[i])) {
                self.records.items[i].deinit(alloc);
                _ = self.records.orderedRemove(i);
                changed = true;
            } else {
                i += 1;
            }
        }
        return changed;
    }
};

fn idDepth(id: []const u8) u8 {
    if (id.len == 0) return 0;
    var depth: u8 = 1;
    for (id) |c| {
        if (c == '/') depth += 1;
    }
    return depth;
}

fn idName(id: []const u8) []const u8 {
    const slash = std.mem.lastIndexOfScalar(u8, id, '/') orelse return id;
    return id[slash + 1 ..];
}

fn idPrefix(id: []const u8, depth: u8) []const u8 {
    var seen: u8 = 0;
    for (id, 0..) |c, i| {
        if (c != '/') continue;
        seen += 1;
        if (seen == depth) return id[0..i];
    }
    return id;
}

fn isSelfOrDescendant(id: []const u8, ancestor: []const u8) bool {
    if (!std.mem.startsWith(u8, id, ancestor)) return false;
    return id.len == ancestor.len or id[ancestor.len] == '/';
}

fn idLessThan(a: []const u8, b: []const u8) bool {
    var ia = std.mem.splitScalar(u8, a, '/');
    var ib = std.mem.splitScalar(u8, b, '/');
    if (a.len == 0) return b.len != 0;
    if (b.len == 0) return false;
    while (true) {
        const sa = ia.next() orelse return ib.peek() != null;
        const sb = ib.next() orelse return false;
        switch (std.mem.order(u8, sa, sb)) {
            .lt => return true,
            .gt => return false,
            .eq => {},
        }
    }
}

const TestParser = struct {
    p: osc.Parser,

    fn init(alloc: Allocator) TestParser {
        return .{ .p = .init(alloc) };
    }

    fn deinit(self: *TestParser) void {
        self.p.deinit();
    }

    fn report(self: *TestParser, body: []const u8) parser.Report {
        self.p.reset();
        self.p.nextSlice("7501;");
        self.p.nextSlice(body);
        return self.p.end(0x07).?.program_status.report;
    }
};

const TestEntry = struct {
    id: []const u8,
    depth: u8,
    placeholder: bool,
    chosen: bool,
    state: State,
    app: []const u8,
};

const Collected = struct {
    items: [32]TestEntry = undefined,
    len: usize = 0,

    fn add(self: *Collected, e: Entry) void {
        self.items[self.len] = .{
            .id = e.id,
            .depth = e.depth,
            .placeholder = e.placeholder,
            .chosen = e.chosen,
            .state = e.state,
            .app = e.app orelse "",
        };
        self.len += 1;
    }

    fn slice(self: *const Collected) []const TestEntry {
        return self.items[0..self.len];
    }
};

fn collect(ps: *const ProgramStatus) Collected {
    var c: Collected = .{};
    ps.forEach(&c, Collected.add);
    return c;
}

test "program status: a report replaces the record with the same id" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    try testing.expect(try ps.apply(alloc, tp.report("state=working:app=claude-code")));
    try testing.expect(try ps.apply(alloc, tp.report("state=done:app=claude-code")));
    const c = collect(&ps);
    try testing.expectEqual(@as(usize, 1), c.len);
    try testing.expectEqual(State.done, c.items[0].state);
    try testing.expectEqualStrings("claude-code", c.items[0].app);
}

test "program status: kind, progress, title and msg are kept decoded" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    _ = try ps.apply(alloc, tp.report("state=blocked:kind=permission:progress=40:title=VGVzdA:msg=QWxsb3c/"));
    const S = struct {
        var seen: ?Entry = null;
        var title: [16]u8 = undefined;
        var msg: [16]u8 = undefined;
        var title_len: usize = 0;
        var msg_len: usize = 0;
        fn visit(_: void, e: Entry) void {
            seen = e;
            @memcpy(title[0..e.title.?.len], e.title.?);
            title_len = e.title.?.len;
            @memcpy(msg[0..e.msg.?.len], e.msg.?);
            msg_len = e.msg.?.len;
        }
    };
    ps.forEach({}, S.visit);
    const e = S.seen.?;
    try testing.expectEqual(State.blocked, e.state);
    try testing.expectEqual(Kind.permission, e.kind);
    try testing.expectEqual(@as(?u8, 40), e.progress);
    try testing.expectEqualStrings("Test", S.title[0..S.title_len]);
    try testing.expectEqualStrings("Allow?", S.msg[0..S.msg_len]);
    try testing.expect(e.chosen);
}

test "program status: clear removes the record and everything under it" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    _ = try ps.apply(alloc, tp.report("state=working"));
    _ = try ps.apply(alloc, tp.report("state=working:id=sub"));
    _ = try ps.apply(alloc, tp.report("state=working:id=sub/a"));
    _ = try ps.apply(alloc, tp.report("state=working:id=subway"));

    try testing.expect(try ps.apply(alloc, tp.report("state=clear:id=sub")));
    const c = collect(&ps);
    try testing.expectEqual(@as(usize, 2), c.len);
    try testing.expectEqualStrings("", c.items[0].id);
    try testing.expectEqualStrings("subway", c.items[1].id);

    try testing.expect(!try ps.apply(alloc, tp.report("state=clear:id=missing")));
    try testing.expect(try ps.apply(alloc, tp.report("state=clear")));
    try testing.expect(ps.isEmpty());
}

test "program status: clearActive keeps done, error and idle" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    _ = try ps.apply(alloc, tp.report("state=blocked:kind=question"));
    _ = try ps.apply(alloc, tp.report("state=working:id=a"));
    _ = try ps.apply(alloc, tp.report("state=done:id=b"));
    _ = try ps.apply(alloc, tp.report("state=error:id=c"));
    _ = try ps.apply(alloc, tp.report("state=idle:id=d"));

    try testing.expect(ps.clearActive(alloc));
    const c = collect(&ps);
    try testing.expectEqual(@as(usize, 4), c.len);
    try testing.expect(c.items[0].placeholder);
    try testing.expectEqualStrings("b", c.items[1].id);
    try testing.expectEqualStrings("c", c.items[2].id);
    try testing.expectEqualStrings("d", c.items[3].id);
    try testing.expect(!ps.clearActive(alloc));
    try testing.expect(ps.clearAll(alloc));
    try testing.expect(!ps.clearAll(alloc));
}

test "program status: tree order, placeholders and app inheritance" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    _ = try ps.apply(alloc, tp.report("state=working:id=deploy/us/east"));
    _ = try ps.apply(alloc, tp.report("state=done:id=build:app=cargo"));
    _ = try ps.apply(alloc, tp.report("state=working:id=build/x"));
    _ = try ps.apply(alloc, tp.report("state=idle:app=claude-code"));
    _ = try ps.apply(alloc, tp.report("state=working:id=deploy-b"));

    const c = collect(&ps);
    const want = [_]TestEntry{
        .{ .id = "", .depth = 0, .placeholder = false, .chosen = false, .state = .idle, .app = "claude-code" },
        .{ .id = "build", .depth = 1, .placeholder = false, .chosen = false, .state = .done, .app = "cargo" },
        .{ .id = "build/x", .depth = 2, .placeholder = false, .chosen = false, .state = .working, .app = "cargo" },
        .{ .id = "deploy", .depth = 1, .placeholder = true, .chosen = false, .state = .idle, .app = "claude-code" },
        .{ .id = "deploy/us", .depth = 2, .placeholder = true, .chosen = false, .state = .idle, .app = "claude-code" },
        .{ .id = "deploy/us/east", .depth = 3, .placeholder = false, .chosen = false, .state = .working, .app = "claude-code" },
        .{ .id = "deploy-b", .depth = 1, .placeholder = false, .chosen = true, .state = .working, .app = "claude-code" },
    };
    try testing.expectEqual(want.len, c.len);
    for (want, c.slice()) |w, got| {
        try testing.expectEqualStrings(w.id, got.id);
        try testing.expectEqual(w.depth, got.depth);
        try testing.expectEqual(w.placeholder, got.placeholder);
        try testing.expectEqual(w.state, got.state);
        try testing.expectEqualStrings(w.app, got.app);
    }
    var chosen_count: usize = 0;
    for (c.slice()) |got| {
        if (got.chosen) chosen_count += 1;
    }
    try testing.expectEqual(@as(usize, 1), chosen_count);
}

test "program status: blocked wins the attention over a working root" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    _ = try ps.apply(alloc, tp.report("state=working"));
    _ = try ps.apply(alloc, tp.report("state=blocked:kind=permission:id=sub/a"));
    const c = collect(&ps);
    try testing.expect(!c.items[0].chosen);
    try testing.expect(c.items[2].chosen);
}

test "program status: at most max_records records" {
    const testing = std.testing;
    const alloc = testing.allocator;
    var tp: TestParser = .init(alloc);
    defer tp.deinit();
    var ps: ProgramStatus = .{};
    defer ps.deinit(alloc);

    var buf: [64]u8 = undefined;
    for (0..max_records) |i| {
        const body = try std.fmt.bufPrint(&buf, "state=working:id=r{d}", .{i});
        try testing.expect(try ps.apply(alloc, tp.report(body)));
    }
    try testing.expect(!try ps.apply(alloc, tp.report("state=working:id=extra")));
    try testing.expect(try ps.apply(alloc, tp.report("state=done:id=r0")));
    try testing.expectEqual(@as(usize, max_records), ps.records.items.len);
}
