/**
 * Splits Swift source into code and comments. String contents become spaces, while the code in
 * string interpolations stays, so patterns match only code and every offset stays in place.
 * @module
 */

/** A comment with its 1-based line. */
export type Comment = {
  /** The comment kind, from its opening characters. */
  kind: '//' | '///' | '/*' | '/**'
  /** The 1-based line where the comment starts. */
  line: number
  /** The 1-based line where the comment ends. */
  end: number
  /** The text after the opening characters, trimmed. */
  text: string
}

/** Source with comments and string contents blanked, and the comments it holds. */
export type Source = {
  /** The source with comments and string contents replaced by spaces. Newlines stay. */
  code: string
  /** Each comment, in source order. */
  comments: readonly Comment[]
}

type Frame =
  | { kind: 'code'; parens: number }
  | { hashes: string; kind: 'string'; multiline: boolean }

/** Blanks comments and string contents in Swift source. */
export function lex(text: string): Source {
  const out = text.split('')
  const comments: Comment[] = []
  const stack: Frame[] = [{ kind: 'code', parens: 0 }]
  let line = 1
  let i = 0
  const blank = (index: number) => {
    if (out[index] !== '\n') out[index] = ' '
  }

  // Each step consumes at least one character, so the loop ends after `text.length` steps.
  while (i < text.length) {
    const frame = stack.at(-1)!
    const c = text[i]!
    if (c === '\n') line++

    if (frame.kind === 'string') {
      const quote = frame.multiline ? '"""' : '"'
      if (text.startsWith(`\\${frame.hashes}(`, i)) {
        for (let k = i; k < i + frame.hashes.length + 2; k++) blank(k)
        i += frame.hashes.length + 2
        stack.push({ kind: 'code', parens: 0 })
        continue
      }
      const escape = 1 + frame.hashes.length
      if (text.startsWith(`\\${frame.hashes}`, i) && i + escape < text.length) {
        // An escape covers its backslash, the raw string's hashes, and one character.
        if (text[i + escape] === '\n') line++
        for (let k = i; k <= i + escape; k++) blank(k)
        i += escape + 1
        continue
      }
      if (text.startsWith(quote + frame.hashes, i)) {
        i += quote.length + frame.hashes.length
        stack.pop()
        continue
      }
      if (!frame.multiline && c === '\n') {
        stack.pop()
        i++
        continue
      }
      blank(i)
      i++
      continue
    }

    if (c === '/' && text[i + 1] === '/') {
      const found = text.indexOf('\n', i)
      const end = found === -1 ? text.length : found
      const body = text.slice(i, end)
      const doc = body.startsWith('///') && !body.startsWith('////')
      comments.push({
        end: line,
        kind: doc ? '///' : '//',
        line,
        text: body.slice(doc ? 3 : 2).trim(),
      })
      for (let k = i; k < end; k++) blank(k)
      i = end
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      const start = line
      const doc = text[i + 2] === '*' && text[i + 3] !== '/'
      let depth = 0
      let k = i
      while (k < text.length) {
        if (text.startsWith('/*', k)) {
          depth++
          k += 2
        } else if (text.startsWith('*/', k)) {
          depth--
          k += 2
          if (depth === 0) break
        } else {
          if (text[k] === '\n') line++
          k++
        }
      }
      comments.push({
        end: line,
        kind: doc ? '/**' : '/*',
        line: start,
        text: text.slice(i + (doc ? 3 : 2), Math.max(i, k - 2)).trim(),
      })
      for (let n = i; n < k; n++) blank(n)
      i = k
      continue
    }

    const raw = /^(#*)("""|")/.exec(text.slice(i, i + 64))
    if (raw && (raw[1] || c === '"')) {
      const hashes = raw[1]!
      i += raw[0].length
      stack.push({ hashes, kind: 'string', multiline: raw[2] === '"""' })
      continue
    }

    if (frame.kind === 'code' && stack.length > 1) {
      if (c === '(') frame.parens++
      else if (c === ')') {
        if (frame.parens === 0) {
          stack.pop()
          blank(i)
          i++
          continue
        }
        frame.parens--
      }
    }
    i++
  }
  return { code: out.join(''), comments }
}

/** Returns a function that maps an offset to its 1-based line. */
export function lines(code: string) {
  const starts = [0]
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1)
  return (offset: number) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid]! <= offset) low = mid
      else high = mid - 1
    }
    return low + 1
  }
}

/** Returns the offset after the bracket that closes the one at `open`, or -1. */
export function close(code: string, open: number) {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  if (!pairs[code[open]!]) return -1
  let depth = 0
  for (let i = open; i < code.length; i++) {
    const c = code[i]!
    if (c in pairs) depth++
    else if (c === ')' || c === ']' || c === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}
