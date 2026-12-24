/** @module Exercises the Swift pack as a process on a Git repository of Swift sources and settings. */
import * as assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as test from 'node:test'
import * as url from 'node:url'

const pack = url.fileURLToPath(
  new URL('../../packs/swift/metrics/swift.ts', import.meta.url),
)

function measure(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swift-pack-'))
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

test.test(
  'reads code, not comments or strings, and applies each exemption',
  () => {
    const results = measure({
      'Package.swift': `// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "Sample",
  targets: [
    .target(
      name: "Sample",
      swiftSettings: [
        .enableUpcomingFeature("MemberImportVisibility"),
        .enableUpcomingFeature("ExistentialAny"),
        .enableUpcomingFeature("ApproachableConcurrency"),
      ]),
    .target(name: "Legacy", swiftSettings: [.swiftLanguageMode(.v5)]),
  ]
)
`,
      'Sources/Sample/Clean.swift': `import Foundation

/// A base that \`Derived\` inherits from.
public class Base {}

/// A final subclass.
public final class Derived: Base {}

/// Documented below its attribute.
@MainActor
public func run(_ value: String?) throws -> Int {
  // Comments may say try! x as! Y and value!.count.
  let text = "try! \\(value ?? "x as! Y") value!"
  /* A nested /* block */ comment with try! */
  guard let value else { return text.count }
  if value != "print(" { return text.count }
  return value.count
}

/// Streams with a bound.
public func stream() -> AsyncStream<Int> {
  AsyncStream(bufferingPolicy: .bufferingNewest(1)) { _ in }
}

/// The lock serializes every access.
nonisolated(unsafe) var counter = 0

/// The caller blocks its actor until the task ends, so the task must leave it.
public func detach() { Task.detached { } }

/// Every line must arrive, so the stream keeps them all.
public func lines() -> AsyncStream<Int> { return AsyncStream { _ in } }
`,
      'Sources/Sample/Risky.swift': `import Foundation

class Plain {}
public func risky(_ value: String?, _ any: Any) {
  let a = try! JSONSerialization.data(withJSONObject: [])
  let b = any as! Int
  let c = value!.count
  if let value = value { print(value, a, b, c) }
  let stream = AsyncStream<Int> { _ in }
  _ = stream
  Task.detached { }
  MainActor.assumeIsolated { }
}
@unchecked Sendable struct Bare {}
/** An old-style doc comment. */
public var undocumentedBelow = 0
public let bare = 1
`,
      'Sources/Tool/main.swift': `print("a tool may print")\n`,
      'Tests/SampleTests/NewTests.swift': `import Testing\n@Test func works() async throws { try await Task.sleep(for: .seconds(1)) }\n`,
      'Tests/SampleTests/OldTests.swift': `import XCTest\nfinal class OldTests: XCTestCase { func testIt() { XCTAssert(try! true) } }\n`,
      'UITests/AppUITests.swift': `import XCTest\nfinal class AppUITests: XCTestCase { func testLaunch() { XCUIApplication().launch() } }\n`,
      'App/project.yml': `settings:\n  base:\n    SWIFT_VERSION: "6.0"\n    SWIFT_UPCOMING_FEATURE_MEMBER_IMPORT_VISIBILITY: YES\n    SWIFT_APPROACHABLE_CONCURRENCY: YES\n`,
    })

    const clean = 'Sources/Sample/Clean.swift'
    const risky = 'Sources/Sample/Risky.swift'
    for (const metric of [
      'force-try',
      'force-cast',
      'force-unwraps',
      'unchecked-sendable',
      'unbounded-streams',
      'detached-tasks',
      'print-calls',
      'final-classes',
      'shorthand-binding',
      'public-docs',
      'doc-comment-style',
    ])
      assert.equal(results.get(`${metric} ${clean}`), 'pass', metric)

    assert.equal(results.get(`force-try ${risky}`), 'fail line 5: try!')
    assert.equal(results.get(`force-cast ${risky}`), 'fail line 6: as!')
    assert.equal(
      results.get(`force-unwraps ${risky}`),
      'fail line 7: force unwrap',
    )
    assert.equal(
      results.get(`shorthand-binding ${risky}`),
      'fail line 8: let value = value',
    )
    assert.equal(results.get(`print-calls ${risky}`), 'fail line 8: print')
    assert.equal(results.get('print-calls Sources/Tool/main.swift'), 'pass')
    assert.equal(
      results.get(`unbounded-streams ${risky}`),
      'fail line 9: AsyncStream without bufferingPolicy or a comment',
    )
    assert.equal(
      results.get(`detached-tasks ${risky}`),
      'fail line 11: Task.detached without a comment',
    )
    assert.equal(
      results.get('isolation-escapes'),
      '1 Sources/Sample/Risky.swift:12',
    )
    assert.equal(
      results.get(`unchecked-sendable ${risky}`),
      'fail line 14: @unchecked Sendable without a comment',
    )
    assert.equal(
      results.get(`final-classes ${risky}`),
      'fail line 3: class Plain is not final',
    )
    assert.equal(
      results.get(`doc-comment-style ${risky}`),
      'fail line 15: /** */ doc comment',
    )
    assert.equal(
      results.get(`public-docs ${risky}`),
      'fail line 4: func risky; line 17: let bare',
    )

    assert.equal(
      results.get('swift-testing Tests/SampleTests/NewTests.swift'),
      'pass',
    )
    assert.equal(
      results.get('swift-testing Tests/SampleTests/OldTests.swift'),
      'fail imports XCTest',
    )
    assert.equal(results.get('swift-testing UITests/AppUITests.swift'), 'pass')
    assert.equal(
      results.get('test-sleeps Tests/SampleTests/NewTests.swift'),
      'fail line 2: Task.sleep',
    )
    assert.equal(
      results.get('force-try Tests/SampleTests/OldTests.swift'),
      undefined,
    )

    assert.equal(
      results.get('language-mode Package.swift'),
      'fail a target opts into Swift 5 mode',
    )
    assert.equal(results.get('upcoming-features Package.swift'), 'pass')
    assert.equal(results.get('language-mode App/project.yml'), 'pass')
    assert.equal(
      results.get('upcoming-features App/project.yml'),
      'fail no ExistentialAny',
    )
    assert.equal(results.get('format-config'), 'fail no .swift-format file')
  },
)

test.test('skips every source metric without Swift files', () => {
  const results = measure({ 'README.md': '# Empty\n' })
  assert.equal(results.get('force-try'), 'skip no tracked Swift files')
  assert.equal(
    results.get('language-mode'),
    'skip no Package.swift or Xcode project',
  )
})
