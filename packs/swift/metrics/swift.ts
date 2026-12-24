/**
 * Measures Swift conventions in Git-tracked Swift source, package manifests, and Xcode settings.
 * swift-format reports formatting, and a lexer that blanks comments and strings reads the rest.
 * @module
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as Lexer from './lexer.js'

const ignored =
  /(^|\/)(\.build|\.swiftpm|DerivedData|Pods|Carthage|node_modules|vendor|Vendor)\//
const tests = /(^|\/)[^/]*Tests?\/|Tests?\.swift$/
const tools =
  /(^|\/)(Examples?|Snippets|Scripts|Benchmarks|Plugins)\/|(^|\/)(main|Package)\.swift$/
const features = [
  'ExistentialAny',
  'InferIsolatedConformances',
  'MemberImportVisibility',
  'NonisolatedNonsendingByDefault',
] as const
const settings: Record<(typeof features)[number], string> = {
  ExistentialAny: 'SWIFT_UPCOMING_FEATURE_EXISTENTIAL_ANY',
  InferIsolatedConformances:
    'SWIFT_UPCOMING_FEATURE_INFER_ISOLATED_CONFORMANCES',
  MemberImportVisibility: 'SWIFT_UPCOMING_FEATURE_MEMBER_IMPORT_VISIBILITY',
  NonisolatedNonsendingByDefault:
    'SWIFT_UPCOMING_FEATURE_NONISOLATED_NONSENDING_BY_DEFAULT',
}
// Approachable Concurrency turns on both features that Swift 6 mode leaves off.
const approachable = [
  'InferIsolatedConformances',
  'NonisolatedNonsendingByDefault',
]

const listed = Bun.spawnSync([
  'git',
  'ls-files',
  '--cached',
  '--deduplicate',
  '-z',
])
if (!listed.success)
  throw new Error(`Could not list tracked files: ${listed.stderr}`)
const tracked = listed.stdout
  .toString()
  .split('\0')
  .filter(
    (file) =>
      file &&
      !ignored.test(file) &&
      fs.lstatSync(file, { throwIfNoEntry: false })?.isFile(),
  )
  .sort()
const files = tracked.filter((file) => file.endsWith('.swift'))
const packages = files.filter((file) => path.basename(file) === 'Package.swift')
const sources = files.filter((file) => path.basename(file) !== 'Package.swift')
const projects = tracked.filter(
  (file) =>
    file.endsWith('.pbxproj') ||
    (/(^|\/)project\.ya?ml$/.test(file) &&
      /SWIFT_VERSION/.test(fs.readFileSync(file, 'utf8'))),
)
const configs = tracked.filter((file) => file.endsWith('.xcconfig'))
const lines: string[] = []

function quote(value: string) {
  return `"${value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replace(/[\r\n]/g, ' ')}"`
}

function emit(metric: string, options: emit.Options) {
  const { file, note, value } = options
  lines.push(
    `${metric}${file ? ` ${quote(file)}` : ''} ${value}${note ? ` note ${quote(note)}` : ''}`,
  )
}

declare namespace emit {
  type Options = {
    file?: string | undefined
    note?: string | undefined
    value: string
  }
}

function check(metric: string, options: check.Options) {
  const { file, problems, unavailable } = options
  if (unavailable)
    return emit(metric, { file, note: unavailable, value: 'skip' })
  const more = problems.length > 5 ? ` (and ${problems.length - 5} more)` : ''
  emit(metric, {
    file,
    note: problems.slice(0, 5).join('; ') + more,
    value: problems.length ? 'fail' : 'pass',
  })
}

declare namespace check {
  type Options = {
    file?: string | undefined
    problems: readonly string[]
    unavailable?: string | undefined
  }
}

/** Runs swift-format's linter and groups its findings by file, or names why it did not run. */
function formatting() {
  const failures = new Map<string, readonly string[]>()
  if (!sources.length) return { failures }
  const commands = [
    ['swift', 'format'],
    ['swift-format'],
    ['xcrun', 'swift-format'],
  ]
  const command = commands.find((argv) => {
    try {
      return Bun.spawnSync([...argv, '--version'], {
        stderr: 'pipe',
        stdout: 'pipe',
      }).success
    } catch {
      // Bun throws when the executable is not on PATH.
      return false
    }
  })
  if (!command)
    return { failures, unavailable: 'swift-format is not installed' }
  for (let i = 0; i < sources.length; i += 400) {
    const run = Bun.spawnSync(
      [...command, 'lint', ...sources.slice(i, i + 400)],
      {
        stderr: 'pipe',
        stdout: 'pipe',
      },
    )
    for (const line of run.stderr.toString().split('\n')) {
      const match = /^(.+?):(\d+):\d+: (?:warning|error): (.*)$/.exec(line)
      if (!match) continue
      const file = path.relative(process.cwd(), path.resolve(match[1]!))
      failures.set(file, [
        ...(failures.get(file) ?? []),
        `line ${match[2]}: ${match[3]}`,
      ])
    }
  }
  return { failures }
}

/** Names the classes that another class in the project inherits from. */
function bases(texts: Map<string, Lexer.Source>) {
  const found = new Set<string>()
  for (const source of texts.values())
    for (const match of source.code.matchAll(
      /\bclass\s+\w+\s*(?:<[^>{]*>)?\s*:\s*([A-Z]\w*)/g,
    ))
      found.add(match[1]!)
  return found
}

/** Finds force unwraps and implicitly unwrapped optionals, outside `@IBOutlet` lines. */
function forceUnwraps(code: string, lineOf: (offset: number) => number) {
  const problems: string[] = []
  for (const match of code.matchAll(/([\w)\]>?])!(?!=)/g)) {
    const before = code.slice(Math.max(0, match.index - 3), match.index + 1)
    if (/(?:^|\W)(?:try|as)$/.test(before) || /\btry$|\bas$/.test(before))
      continue
    const lineStart = code.lastIndexOf('\n', match.index) + 1
    const lineEnd = code.indexOf('\n', match.index)
    if (
      /@IBOutlet/.test(code.slice(lineStart, lineEnd < 0 ? undefined : lineEnd))
    )
      continue
    problems.push(`line ${lineOf(match.index)}: force unwrap`)
  }
  return problems
}

/** Finds async streams that buffer without a bound, by offset and type name. */
function unboundedStreams(code: string) {
  const found: { index: number; kind: string }[] = []
  for (const match of code.matchAll(
    /\b(AsyncStream|AsyncThrowingStream)\b(\s*<[^>{(]*>)?(\s*\.\s*makeStream)?\s*([({])/g,
  )) {
    const open = match.index + match[0].length - 1
    if (match[4] === '(') {
      const end = Lexer.close(code, open)
      if (
        /\bbufferingPolicy\s*:/.test(
          code.slice(open, end < 0 ? undefined : end),
        )
      )
        continue
    } else if (
      !/(?:[=(,]|\breturn)\s*$/.test(
        code.slice(Math.max(0, match.index - 16), match.index),
      )
    )
      continue
    found.push({ index: match.index, kind: match[1]! })
  }
  return found
}

/** Finds `public` and `open` declarations without a doc comment above their attributes. */
function undocumented(source: Lexer.Source) {
  const rows = source.code.split('\n')
  const docEnds = new Set(
    source.comments
      .filter((c) => c.kind === '///' || c.kind === '/**')
      .map((c) => c.end),
  )
  const problems: string[] = []
  rows.forEach((row, index) => {
    const match =
      /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:public|open)\s+(?:(?:static|class|final|mutating|nonmutating|convenience|required|nonisolated|dynamic|lazy|indirect|weak|unowned)\s+)*(func|var|let|init|subscript|struct|class|enum|protocol|actor|typealias|macro)\b\s*(\w*)/.exec(
        row,
      )
    if (!match || /\boverride\b/.test(row)) return
    let above = index - 1
    while (above >= 0 && /^\s*@\w+(?:\([^)]*\))?\s*$/.test(rows[above]!))
      above--
    if (!docEnds.has(above + 1))
      problems.push(`line ${index + 1}: ${match[1]} ${match[2] ?? ''}`.trim())
  })
  return problems
}

const fmt = formatting()
const lexed = new Map(
  sources.map((file) => [file, Lexer.lex(fs.readFileSync(file, 'utf8'))]),
)
const inherited = bases(lexed)
const escapes: string[] = []

if (!sources.length)
  for (const metric of [
    'formatted',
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
    emit(metric, { note: 'no tracked Swift files', value: 'skip' })

for (const [file, source] of lexed) {
  const { code } = source
  const lineOf = Lexer.lines(code)
  const at = (offset: number) => `line ${lineOf(offset)}`
  const test = tests.test(file)
  const matches = (pattern: RegExp) => [...code.matchAll(pattern)]

  check('formatted', {
    file,
    problems: fmt.failures.get(file) ?? [],
    unavailable: fmt.unavailable,
  })
  check('doc-comment-style', {
    file,
    problems: source.comments
      .filter((c) => c.kind === '/**')
      .map((c) => `line ${c.line}: /** */ doc comment`),
  })

  if (test) {
    const xctest = /^\s*(?:@testable\s+)?import\s+XCTest\b/m.test(code)
    const needsXCTest = /\bXCUIApplication\b|\bmeasure\s*(?:\(|\{)/.test(code)
    check('swift-testing', {
      file,
      problems: xctest && !needsXCTest ? ['imports XCTest'] : [],
    })
    check('test-sleeps', {
      file,
      problems: matches(/\b(Task\.sleep|Thread\.sleep|usleep|sleep)\s*\(/g).map(
        (m) => `${at(m.index)}: ${m[1]}`,
      ),
    })
    continue
  }

  check('force-try', {
    file,
    problems: matches(/\btry!/g).map((m) => `${at(m.index)}: try!`),
  })
  check('force-cast', {
    file,
    problems: matches(/\bas!/g).map((m) => `${at(m.index)}: as!`),
  })
  check('force-unwraps', { file, problems: forceUnwraps(code, lineOf) })

  const commented = (offset: number) => {
    const line = lineOf(offset)
    return source.comments.some((c) => c.end >= line - 2 && c.line <= line)
  }
  check('unchecked-sendable', {
    file,
    problems: matches(
      /@unchecked\s+Sendable\b|\bnonisolated\s*\(\s*unsafe\s*\)/g,
    )
      .filter((m) => !commented(m.index))
      .map(
        (m) => `${at(m.index)}: ${m[0].replace(/\s+/g, ' ')} without a comment`,
      ),
  })
  check('unbounded-streams', {
    file,
    problems: unboundedStreams(code)
      .filter((s) => !commented(s.index))
      .map(
        (s) => `${at(s.index)}: ${s.kind} without bufferingPolicy or a comment`,
      ),
  })
  check('detached-tasks', {
    file,
    problems: matches(/\bTask(?:\s*<[^>]*>)?\s*\.\s*detached\b/g)
      .filter((m) => !commented(m.index))
      .map((m) => `${at(m.index)}: Task.detached without a comment`),
  })
  for (const m of matches(/\bassumeIsolated\b|@preconcurrency\b/g))
    escapes.push(`${file}:${lineOf(m.index)}`)

  check('print-calls', {
    file,
    problems:
      tools.test(file) || /(^|\s)@main\b/.test(code)
        ? []
        : matches(/(^|[^.\w])(print|debugPrint|NSLog)\s*\(/g).map(
            (m) => `${at(m.index + m[1]!.length)}: ${m[2]}`,
          ),
  })
  check('final-classes', {
    file,
    problems: matches(
      /(^|[\s;{}])((?:(?:public|internal|private|fileprivate|package|open|final|nonisolated)\s+)*)class\s+([A-Z_]\w*)/g,
    )
      .filter((m) => !/\b(?:final|open)\b/.test(m[2]!) && !inherited.has(m[3]!))
      .map((m) => `${at(m.index + m[1]!.length)}: class ${m[3]} is not final`),
  })
  check('shorthand-binding', {
    file,
    problems: matches(
      /(?:\bif|\bguard|\bwhile|,)\s*(let|var)\s+(\w+)\s*=\s*\2\s*(?=,|\{|\belse\b)/g,
    ).map((m) => `${at(m.index)}: ${m[1]} ${m[2]} = ${m[2]}`),
  })
  check('public-docs', { file, problems: undocumented(source) })
}

if (sources.length)
  emit('isolation-escapes', {
    note:
      escapes.slice(0, 5).join(', ') +
      (escapes.length > 5 ? ` (and ${escapes.length - 5} more)` : ''),
    value: String(escapes.length),
  })
else
  emit('isolation-escapes', { note: 'no tracked Swift files', value: 'skip' })

if (!sources.some((file) => tests.test(file))) {
  emit('swift-testing', { note: 'no Swift test files', value: 'skip' })
  emit('test-sleeps', { note: 'no Swift test files', value: 'skip' })
}

check('format-config', {
  problems: tracked.some((file) => path.basename(file) === '.swift-format')
    ? []
    : ['no .swift-format file'],
  unavailable: sources.length ? undefined : 'no tracked Swift files',
})

const xcode = configs.map((file) => fs.readFileSync(file, 'utf8')).join('\n')

for (const file of packages) {
  const text = fs.readFileSync(file, 'utf8')
  const code = Lexer.lex(text).code
  const tools = Number(/swift-tools-version\s*:\s*(\d+)/.exec(text)?.[1] ?? 0)
  const v5 =
    /swiftLanguageModes?\s*:\s*\[\s*\.v5|swiftLanguageVersions\s*:\s*\[\s*\.v5|swiftLanguageMode\s*\(\s*\.v5/.test(
      code,
    )
  check('language-mode', {
    file,
    problems: [
      ...(tools >= 6
        ? []
        : [
            `swift-tools-version ${tools || 'missing'} defaults to Swift 5 mode`,
          ]),
      ...(v5 ? ['a target opts into Swift 5 mode'] : []),
    ],
  })
  const enabled = (feature: string) =>
    text.includes(`enableUpcomingFeature("${feature}")`) ||
    (approachable.includes(feature) &&
      text.includes('enableUpcomingFeature("ApproachableConcurrency")'))
  check('upcoming-features', {
    file,
    problems: features
      .filter((feature) => !enabled(feature))
      .map((feature) => `no ${feature}`),
  })
}

for (const file of projects) {
  const text = `${fs.readFileSync(file, 'utf8')}\n${xcode}`
  const versions = [...text.matchAll(/SWIFT_VERSION\s*[:=]\s*"?(\d+)/g)].map(
    (m) => Number(m[1]),
  )
  check('language-mode', {
    file,
    problems: versions.filter((v) => v < 6).map((v) => `SWIFT_VERSION ${v}`),
  })
  const on = (key: string) =>
    new RegExp(`${key}\\s*[:=]\\s*"?(?:YES|yes|true)`).test(text)
  const enabled = (feature: (typeof features)[number]) =>
    on(settings[feature]) ||
    new RegExp(`-enable-upcoming-feature\\s+${feature}\\b`).test(text) ||
    (approachable.includes(feature) && on('SWIFT_APPROACHABLE_CONCURRENCY'))
  check('upcoming-features', {
    file,
    problems: features
      .filter((feature) => !enabled(feature))
      .map((feature) => `no ${feature}`),
  })
}

if (!packages.length && !projects.length) {
  emit('language-mode', {
    note: 'no Package.swift or Xcode project',
    value: 'skip',
  })
  emit('upcoming-features', {
    note: 'no Package.swift or Xcode project',
    value: 'skip',
  })
}

const output = process.env.UPHILL_METRICS
if (!output) throw new Error('UPHILL_METRICS is not set')
fs.appendFileSync(output, lines.length ? `${lines.join('\n')}\n` : '')
