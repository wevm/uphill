/**
 * Measures Zig conventions in Git-tracked Zig source and `build.zig.zon` manifests. `zig fmt`
 * reports formatting, and a lexer that blanks comments and literals reads the rest.
 * @module
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as Lexer from './lexer.js'

const ignored =
  /(^|\/)(\.?zig-cache|zig-out|node_modules|vendor|Vendor|third_party)\//
const tests = /(^|\/)(tests?|testing)\/|(^|\/)test_[^/]*\.zig$|_test\.zig$/
const allocators =
  /\bstd\.heap\.(page_allocator|c_allocator|raw_c_allocator|smp_allocator)\b/g
const camel = /^[a-z][A-Za-z0-9]*$/
const title = /^[A-Z][A-Za-z0-9]*$/
const snake = /^[a-z][a-z0-9_]*$/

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
const files = tracked.filter((file) => file.endsWith('.zig'))
const manifests = tracked.filter(
  (file) => path.basename(file) === 'build.zig.zon',
)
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

/** Lists the files `zig fmt --check` reports, or the reason it could not run. */
function formatting() {
  if (!files.length) return { failures: new Map<string, string>() }
  const run = (() => {
    try {
      return Bun.spawnSync(['zig', 'fmt', '--check', ...files], {
        stderr: 'pipe',
        stdout: 'pipe',
      })
    } catch {
      // Bun throws when the executable is not on PATH.
      return undefined
    }
  })()
  if (!run)
    return {
      failures: new Map<string, string>(),
      unavailable: 'zig is not installed',
    }
  if (run.exitCode === null || (run.exitCode !== 0 && run.exitCode !== 1))
    return {
      failures: new Map<string, string>(),
      unavailable: 'zig fmt did not run',
    }
  const failures = new Map<string, string>()
  for (const line of run.stdout.toString().split('\n'))
    if (line.trim()) failures.set(line.trim(), 'zig fmt would change it')
  for (const line of run.stderr.toString().split('\n')) {
    const match = /^(.+?):(\d+):\d+: error: (.*)$/.exec(line)
    if (match) failures.set(match[1]!, `line ${match[2]}: ${match[3]}`)
  }
  return { failures }
}

/** Returns the ranges of `test` blocks, which may print and use any allocator. */
function testRanges(code: string) {
  return Lexer.items(code)
    .filter((item) => /^test\b/.test(item.head))
    .map((item) => [item.start, item.end] as const)
}

/** Reports whether a container body declares fields at its outer level. */
function hasFields(code: string, options: Lexer.items.Options = {}) {
  return Lexer.items(code, options).some((item) => {
    const bare = item.head.replace(/^comptime\s+/, '')
    return (
      /^(?:@"[^"]*"|[A-Za-z_]\w*)\s*:/.test(bare) &&
      !/^(?:pub|const|var|fn|test|usingnamespace|extern|export|threadlocal)\b/.test(
        bare,
      )
    )
  })
}

/** Finds names that break the style guide's casing rules. */
function naming(code: string, lineOf: (offset: number) => number) {
  const problems: string[] = []
  for (const match of code.matchAll(
    /(^|[\s;{}])((?:pub\s+)?(?:inline\s+|noinline\s+)?)fn\s+([A-Za-z_]\w*)\s*\(/g,
  )) {
    const name = match[3]!
    const lineStart = code.lastIndexOf('\n', match.index) + 1
    // A C function keeps its C name.
    if (
      /\b(?:extern|export)\b/.test(
        code.slice(lineStart, match.index + match[0].length),
      )
    )
      continue
    const open = match.index + match[0].length - 1
    const after = Lexer.close(code, open)
    if (after < 0) continue
    const body = code.slice(after).search(/[{;]/)
    const returns = code
      .slice(after, body < 0 ? undefined : after + body)
      .trim()
    const typeFunction = returns === 'type'
    const ok = typeFunction ? title.test(name) : camel.test(name)
    if (!ok)
      problems.push(
        `line ${lineOf(match.index + match[1]!.length)}: ${name} should be ${typeFunction ? 'TitleCase' : 'camelCase'}`,
      )
  }
  for (const match of code.matchAll(
    /\bconst\s+([A-Za-z_]\w*)\s*=\s*(?:extern\s+|packed\s+)?(struct|enum|union|opaque|error)\b[^{;]*\{/g,
  )) {
    const name = match[1]!
    const open = match.index + match[0].length - 1
    const kind = match[2]!
    const fields =
      kind !== 'struct' ||
      hasFields(code, { from: open + 1, to: Lexer.close(code, open) - 1 })
    if (fields && !title.test(name))
      problems.push(
        `line ${lineOf(match.index)}: type ${name} should be TitleCase`,
      )
  }
  return problems
}

/** Finds private container-level declarations that nothing else in the file names. */
function deadDeclarations(code: string, lineOf: (offset: number) => number) {
  const problems: string[] = []
  for (const item of Lexer.items(code)) {
    const match =
      /^(?:inline\s+|noinline\s+|threadlocal\s+)?(?:const|var|fn)\s+([A-Za-z_]\w*)\b/.exec(
        item.head,
      )
    if (!match || match[1] === '_') continue
    const uses =
      code.match(new RegExp(`(?<![\\w@])${match[1]}\\b`, 'g'))?.length ?? 0
    if (uses <= 1)
      problems.push(`line ${lineOf(item.start)}: ${match[1]} is unused`)
  }
  return problems
}

/** Finds `pub` declarations without a `///` comment on the line above. */
function undocumented(
  source: Lexer.Source,
  lineOf: (offset: number) => number,
) {
  const docs = new Set(
    source.comments.filter((c) => c.kind === '///').map((c) => c.line),
  )
  const problems: string[] = []
  for (const match of source.code.matchAll(
    /^[ \t]*pub\s+(?:inline\s+|noinline\s+|export\s+|extern\s+|threadlocal\s+)*(const|var|fn)\s+([A-Za-z_]\w*)([^\n]*)/gm,
  )) {
    const [, kind, name, rest] = match as unknown as [
      string,
      string,
      string,
      string,
    ]
    // The runtime calls `main`, and the build runner calls `build`.
    if (kind === 'fn' && (name === 'main' || name === 'build')) continue
    if (
      kind !== 'fn' &&
      /^\s*(?::[^=]*)?=\s*(?:@import\([^)]*\)|[A-Za-z_][\w.]*)\s*;/.test(rest)
    )
      continue
    const line = lineOf(match.index + match[0].search(/\S/))
    if (!docs.has(line - 1)) problems.push(`line ${line}: pub ${kind} ${name}`)
  }
  return problems
}

const fmt = formatting()

if (!files.length)
  for (const metric of [
    'formatted',
    'naming',
    'file-names',
    'debug-prints',
    'error-comparisons',
    'swallowed-errors',
    'error-boundaries',
    'global-allocators',
    'dead-declarations',
    'module-docs',
    'public-docs',
  ])
    emit(metric, { note: 'no tracked Zig files', value: 'skip' })

for (const file of files) {
  const text = fs.readFileSync(file, 'utf8')
  const source = Lexer.lex(text)
  const { code } = source
  const lineOf = Lexer.lines(code)
  const at = (offset: number) => `line ${lineOf(offset)}`
  const inTests = testRanges(code)
  const exempt =
    tests.test(file) ||
    path.basename(file) === 'build.zig' ||
    /\bpub\s+fn\s+main\s*\(/.test(code)
  const production = (offset: number) =>
    !exempt && !inTests.some((range) => offset >= range[0] && offset < range[1])
  const comments = new Set(source.comments.map((c) => c.line))
  const matches = (pattern: RegExp) => [...code.matchAll(pattern)]

  check('formatted', {
    file,
    problems: fmt.failures.has(file) ? [fmt.failures.get(file)!] : [],
    unavailable: fmt.unavailable,
  })
  check('naming', { file, problems: naming(code, lineOf) })

  const stem = path.basename(file, '.zig')
  const typeFile = hasFields(code)
  const nameOk = typeFile ? title.test(stem) : snake.test(stem)
  check('file-names', {
    file,
    problems: nameOk
      ? []
      : [
          `${stem}.zig ${typeFile ? 'has top-level fields, so name it in TitleCase' : 'has no top-level fields, so name it in snake_case'}`,
        ],
  })

  check('debug-prints', {
    file,
    problems: matches(/\bstd\.debug\.print\s*\(/g)
      .filter((m) => production(m.index))
      .map((m) => `${at(m.index)}: std.debug.print`),
  })
  check('error-comparisons', {
    file,
    problems: matches(/[!=]=\s*error\.\w+|\berror\.\w+\s*[!=]=/g).map(
      (m) => `${at(m.index)}: ${m[0].replace(/\s+/g, ' ')}`,
    ),
  })
  check('swallowed-errors', {
    file,
    problems: matches(/\bcatch\s*(?:\|[^|]*\|\s*)?\{\s*\}/g)
      .filter((m) => {
        const line = lineOf(m.index)
        return !comments.has(line) && !comments.has(line - 1)
      })
      .map((m) => `${at(m.index)}: catch {} without a reason`),
  })
  check('error-boundaries', {
    file,
    problems: matches(
      /(^|[\s;{}])pub\s+(?:inline\s+)?fn\s+(\w+)\s*\(/g,
    ).flatMap((m) => {
      const after = Lexer.close(code, m.index + m[0].length - 1)
      if (after < 0) return []
      const end = code.slice(after).search(/[{;]/)
      const returns = code.slice(after, end < 0 ? undefined : after + end)
      return /\banyerror\b/.test(returns)
        ? [`${at(m.index + m[1]!.length)}: ${m[2]} returns anyerror`]
        : []
    }),
  })
  check('global-allocators', {
    file,
    problems: matches(allocators)
      .filter((m) => production(m.index))
      .map((m) => `${at(m.index)}: ${m[1]}`),
  })
  check('dead-declarations', { file, problems: deadDeclarations(code, lineOf) })

  const firstCode = code.search(/\S/)
  const firstModuleDoc = source.comments.find((c) => c.kind === '//!')
  check('module-docs', {
    file,
    problems:
      firstModuleDoc &&
      (firstCode < 0 || firstModuleDoc.line <= lineOf(firstCode))
        ? []
        : ['the file does not start with a //! comment'],
  })
  // Test files expose helpers to other tests, not an API, so they need no doc comments.
  if (!tests.test(file))
    check('public-docs', { file, problems: undocumented(source, lineOf) })
}

if (!manifests.length) {
  emit('zig-version', { note: 'no build.zig.zon', value: 'skip' })
  emit('package-paths', { note: 'no build.zig.zon', value: 'skip' })
}
for (const file of manifests) {
  const code = Lexer.lex(fs.readFileSync(file, 'utf8')).code
  const text = fs.readFileSync(file, 'utf8')
  const build = path.join(path.dirname(file), 'build.zig')
  const buildText = fs.existsSync(build)
    ? Lexer.lex(fs.readFileSync(build, 'utf8')).code
    : ''
  const declared = /\.minimum_zig_version\s*=/.test(code)
  const checked = /\bminimum_zig_version\b|\bzig_version\b/.test(buildText)
  check('zig-version', {
    file,
    problems: [
      ...(declared ? [] : ['no .minimum_zig_version']),
      ...(checked
        ? []
        : ['build.zig does not compare builtin.zig_version with it']),
    ],
  })
  const paths = /\.paths\s*=\s*\.\{([^}]*)\}/.exec(text)
  check('package-paths', {
    file,
    problems: (() => {
      if (!paths) return ['no .paths']
      if (/""/.test(paths[1]!))
        return [
          '.paths lists the package root, so every file in the directory ships',
        ]
      return []
    })(),
  })
}

const output = process.env.UPHILL_METRICS
if (!output) throw new Error('UPHILL_METRICS is not set')
fs.appendFileSync(output, lines.length ? `${lines.join('\n')}\n` : '')
