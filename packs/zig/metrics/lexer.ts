/**
 * Splits Zig source into code and comments. String, character, and multiline string contents
 * become spaces, so patterns match only code, and every offset and line stays where it was.
 * @module
 */

/** A `//`, `///`, or `//!` comment with its 1-based line. */
export type Comment = {
  /** The comment kind, from its opening slashes. */
  kind: '//' | '///' | '//!'
  /** The 1-based line of the comment. */
  line: number
  /** The text after the opening slashes, trimmed. */
  text: string
}

/** Source with literal contents blanked, and the comments it holds. */
export type Source = {
  /** The source with comments and literal contents replaced by spaces. Newlines stay. */
  code: string
  /** Each comment, in source order. */
  comments: readonly Comment[]
}

/** Blanks comments and literal contents in Zig source. */
export function lex(text: string): Source {
  const out = text.split('')
  const comments: Comment[] = []
  let line = 1
  let i = 0
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '
  }

  while (i < text.length) {
    const c = text[i]
    if (c === '\n') {
      line++
      i++
      continue
    }
    if (c === '/' && text[i + 1] === '/') {
      const end =
        text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i)
      const body = text.slice(i, end)
      const kind = (() => {
        if (body.startsWith('//!')) return '//!'
        if (body.startsWith('///') && !body.startsWith('////')) return '///'
        return '//'
      })()
      comments.push({ kind, line, text: body.slice(kind.length).trim() })
      blank(i, end)
      i = end
      continue
    }
    if (c === '\\' && text[i + 1] === '\\') {
      const end =
        text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i)
      blank(i + 2, end)
      i = end
      continue
    }
    if (c === '"' || c === "'") {
      let k = i + 1
      while (k < text.length && text[k] !== c && text[k] !== '\n')
        k += text[k] === '\\' ? 2 : 1
      blank(i + 1, Math.min(k, text.length))
      i = k + 1
      continue
    }
    i++
  }
  return { code: out.join(''), comments }
}

/** A declaration, field, or block at one level of a container. */
export type Item = {
  /** The offset where the item ends, after its `;`, `,`, or closing brace. */
  end: number
  /** The item's code, trimmed, with nested braces kept. */
  head: string
  /** The offset of the item's first character. */
  start: number
}

/** Lists the items between `from` and `to` that sit at the outer level of that range. */
export function items(code: string, options: items.Options = {}) {
  const from = options.from ?? 0
  const to = options.to ?? code.length
  const found: Item[] = []
  let depth = 0
  let start = from

  const push = (end: number) => {
    const raw = code.slice(start, end)
    const head = raw.trim()
    if (head) found.push({ end, head, start: start + raw.indexOf(head[0]!) })
    start = end
  }

  for (let i = from; i < to; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      depth--
      if (depth === 0 && c === '}') {
        const head = code.slice(start, i).trim()
        const bare = head.replace(
          /^(?:pub\s+|export\s+|inline\s+|noinline\s+)+/,
          '',
        )
        if (/^(?:fn\b|test\b|comptime\b)/.test(bare)) push(i + 1)
      }
    } else if (depth === 0 && (c === ';' || c === ',')) push(i + 1)
  }
  push(to)
  return found
}

/** The types of `items`. */
export declare namespace items {
  /** The range to scan. */
  type Options = {
    /** The first offset of the range. */
    from?: number | undefined
    /** The offset after the range. */
    to?: number | undefined
  }
}

/** Returns the offset after the bracket that closes the one at `open`. */
export function close(code: string, open: number) {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const want = pairs[code[open]!]
  if (!want) return -1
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
