/** @module Exercises the Zig pack as a process on a Git repository of Zig sources and manifests. */
import * as assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as test from 'node:test'
import * as url from 'node:url'

const pack = url.fileURLToPath(
  new URL('../../packs/zig/metrics/zig.ts', import.meta.url),
)

function measure(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zig-pack-'))
  try {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), text)
    }
    childProcess.execFileSync('git', ['init', '--quiet'], { cwd: root })
    childProcess.execFileSync('git', ['add', '.'], { cwd: root })
    const output = path.join(root, '.measurements')
    fs.writeFileSync(output, '')
    childProcess.execFileSync('bun', [pack], {
      cwd: root,
      env: { ...process.env, UPHILL_METRICS: output },
    })
    const results = new Map<string, string>()
    for (const line of fs.readFileSync(output, 'utf8').trim().split('\n')) {
      const match = /^(\S+) (?:"([^"]*)" )?(\S+)(?: note "(.*)")?$/.exec(line)
      if (match)
        results.set(
          `${match[1]} ${match[2] ?? ''}`.trim(),
          `${match[3]}${match[4] ? ` ${match[4]}` : ''}`,
        )
    }
    return results
  } finally {
    fs.rmSync(root, { force: true, recursive: true })
  }
}

const zigAvailable = (() => {
  try {
    return childProcess.spawnSync('zig', ['version']).status === 0
  } catch {
    return false
  }
})()

test.test(
  'reads code, not comments or strings, and applies each exemption',
  () => {
    const results = measure({
      'build.zig': `//! Builds the package.
const std = @import("std");
const builtin = @import("builtin");
const zon=@import("build.zig.zon");

pub fn build(b: *std.Build) void {
    if (builtin.zig_version.order(std.SemanticVersion.parse(zon.minimum_zig_version) catch unreachable) == .lt) @panic("old zig");
    std.debug.print("{s}\\n", .{b.install_path});
}
`,
      'build.zig.zon': `.{ .name = .sample, .version = "0.0.0", .minimum_zig_version = "0.17.1", .paths = .{ "build.zig", "build.zig.zon", "src" } }\n`,
      'src/Widget.zig': `//! A widget, a type with fields.
const std = @import("std");

width: u32,
height: u32 = 0,

/// Reports the area.
pub fn area(self: @This()) u64 {
    // A comment that mentions x == error.Comment and catch {} is not code.
    const text = "== error.String";
    _ = text;
    return @as(u64, self.width) * self.height;
}

test "area" {
    std.debug.print("{d}\\n", .{area(.{ .width = 2 })});
    _ = std.heap.page_allocator;
}
`,
      'src/bad_type.zig': `//! A type file named in snake_case.
value: u8,
`,
      'src/Helpers.zig': `const std = @import("std");
const unused = 1;
const used = 2;

/// Documented.
pub fn documented() u8 {
    return used;
}
pub const alias = std.mem;
pub fn bare() u8 {
    return 0;
}
fn do_thing() void {}
fn List(comptime T: type) type {
    return []T;
}
fn list(comptime T: type) type {
    return []T;
}
extern "c" fn write_all(fd: c_int) c_int;
`,
      'src/errors.zig': `//! Error handling.
const std = @import("std");

/// Runs.
pub fn run(callback: *const fn () anyerror!void) anyerror!void {
    callback() catch {};
    // The error is already logged.
    callback() catch {};
    if (std.fs.cwd().openFile("x", .{})) |_| {} else |err| if (err == error.FileNotFound) return;
    const memory = std.heap.page_allocator;
    _ = memory;
    std.debug.print("hi\\n", .{});
}

/// Takes a callback that may return any error.
pub fn wrap(callback: *const fn () anyerror!void) !void {
    try callback();
}
`,
      'test/harness.zig': `//! Helpers that the tests share.
pub fn start() void {}
`,
      'src/main.zig': `//! The program.
const std = @import("std");

pub fn main() void {
    std.debug.print("hello\\n", .{});
    _ = std.heap.page_allocator;
}
`,
      'old/build.zig.zon': `.{ .name = .old, .version = "0.0.0", .paths = .{""} }\n`,
    })

    assert.equal(results.get('file-names src/Widget.zig'), 'pass')
    assert.match(
      results.get('file-names src/bad_type.zig')!,
      /^fail .*TitleCase/,
    )
    assert.match(
      results.get('file-names src/Helpers.zig')!,
      /^fail .*snake_case/,
    )

    assert.equal(
      results.get('naming src/Helpers.zig'),
      'fail line 13: do_thing should be camelCase; line 17: list should be TitleCase',
    )
    assert.equal(results.get('error-comparisons src/Widget.zig'), 'pass')
    assert.equal(
      results.get('error-comparisons src/errors.zig'),
      'fail line 9: == error.FileNotFound',
    )
    assert.equal(
      results.get('swallowed-errors src/errors.zig'),
      'fail line 6: catch {} without a reason',
    )
    assert.equal(
      results.get('error-boundaries src/errors.zig'),
      'fail line 5: run returns anyerror',
    )

    assert.equal(results.get('debug-prints src/Widget.zig'), 'pass')
    assert.equal(results.get('debug-prints src/main.zig'), 'pass')
    assert.equal(results.get('debug-prints build.zig'), 'pass')
    assert.equal(
      results.get('debug-prints src/errors.zig'),
      'fail line 12: std.debug.print',
    )
    assert.equal(results.get('global-allocators src/Widget.zig'), 'pass')
    assert.equal(results.get('global-allocators src/main.zig'), 'pass')
    assert.equal(
      results.get('global-allocators src/errors.zig'),
      'fail line 10: page_allocator',
    )

    assert.equal(
      results.get('dead-declarations src/Helpers.zig'),
      'fail line 2: unused is unused; line 13: do_thing is unused; line 14: List is unused; line 17: list is unused',
    )
    assert.equal(
      results.get('module-docs src/Helpers.zig'),
      'fail the file does not start with a //! comment',
    )
    assert.equal(results.get('module-docs src/Widget.zig'), 'pass')
    assert.equal(
      results.get('public-docs src/Helpers.zig'),
      'fail line 10: pub fn bare',
    )
    assert.equal(results.get('public-docs build.zig'), 'pass')
    assert.equal(results.get('public-docs test/harness.zig'), undefined)
    assert.equal(results.get('module-docs test/harness.zig'), 'pass')

    assert.equal(results.get('zig-version build.zig.zon'), 'pass')
    assert.equal(results.get('package-paths build.zig.zon'), 'pass')
    assert.equal(
      results.get('zig-version old/build.zig.zon'),
      'fail no .minimum_zig_version; build.zig does not compare builtin.zig_version with it',
    )
    assert.match(
      results.get('package-paths old/build.zig.zon')!,
      /^fail \.paths lists the package root/,
    )

    if (zigAvailable) {
      assert.equal(results.get('formatted src/Widget.zig'), 'pass')
      assert.equal(
        results.get('formatted build.zig'),
        'fail zig fmt would change it',
      )
    } else assert.match(results.get('formatted src/Widget.zig')!, /^skip/)
  },
)

test.test('skips every source metric without Zig files', () => {
  const results = measure({ 'README.md': '# Empty\n' })
  assert.equal(results.get('naming'), 'skip no tracked Zig files')
  assert.equal(results.get('zig-version'), 'skip no build.zig.zon')
})
