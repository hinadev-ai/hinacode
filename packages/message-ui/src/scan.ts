type Frame =
  | { readonly kind: "js"; readonly close: string; readonly header?: boolean }
  | { readonly kind: "template" }
  | { readonly kind: "tag"; readonly name: string }
  | { readonly kind: "children"; readonly name: string }

export interface Cut {
  readonly at: number
  readonly closers: string
}

export interface Scan {
  readonly breaks: ReadonlyArray<number>
  readonly cuts: ReadonlyArray<Cut>
}

const CLOSING: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" }
const WORD = /[\p{ID_Start}$_][\p{ID_Continue}$]*/uy
const NUMBER = /\d[\w.]*/y
const TAG_NAME = /[A-Za-z][\w.-]*/y
const CLOSING_TAG = /<\/\s*[\w.-]*\s*>/y
const HEADER_KEYWORDS = new Set(["if", "for", "while", "with"])
const EXPRESSION_KEYWORDS = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "new", "else", "do"])

const matchAt = (pattern: RegExp, source: string, at: number) => {
  pattern.lastIndex = at
  return pattern.exec(source)?.[0]
}

const closersOf = (stack: ReadonlyArray<Frame>) =>
  stack
    .toReversed()
    .map((frame) => {
      switch (frame.kind) {
        case "js":
          return frame.close
        case "template":
          return "`"
        case "tag":
          return "/>"
        case "children":
          return `</${frame.name}>`
      }
    })
    .join("")

const stringEnd = (source: string, at: number) => {
  for (let index = at + 1; index < source.length; index++) {
    if (source[index] === "\\") index++
    else if (source[index] === source[at]) return index + 1
  }
  return source.length + 1
}

const regexEnd = (source: string, at: number) => {
  let inClass = false
  for (let index = at + 1; index < source.length; index++) {
    const char = source[index]
    if (char === "\n") return at + 1
    if (char === "\\") index++
    else if (char === "[") inClass = true
    else if (char === "]") inClass = false
    else if (char === "/" && !inClass) return index + 1
  }
  return source.length + 1
}

const startsLine = (source: string, at: number) => source.slice(source.lastIndexOf("\n", at - 1) + 1, at).trim() === ""

export const scan = (source: string): Scan => {
  const stack: Array<Frame> = []
  const breaks: Array<number> = []
  const cuts: Array<Cut> = []
  let at = 0
  let expressionAllowed = true
  let afterRoot = false
  let awaitsHeader = false

  const cut = () => {
    if (at <= source.length) cuts.push({ at, closers: closersOf(stack) })
  }

  const openTag = () => {
    const name = matchAt(TAG_NAME, source, at + 1) ?? ""
    at += 1 + name.length
    stack.push({ kind: "tag", name })
  }

  const elementEnded = () => {
    expressionAllowed = false
    afterRoot = stack.length === 0
    const parent = stack.at(-1)
    if (parent === undefined || parent.kind === "children") cut()
  }

  while (at < source.length) {
    const char = source[at]!
    const frame = stack.at(-1)

    if (frame?.kind === "template") {
      if (char === "\\") at += 2
      else if (char === "`") {
        stack.pop()
        expressionAllowed = false
        at++
      } else if (char === "$" && source[at + 1] === "{") {
        stack.push({ kind: "js", close: "}" })
        expressionAllowed = true
        at += 2
      } else at++
      continue
    }

    if (frame?.kind === "tag") {
      if (char === '"' || char === "'") {
        const end = source.indexOf(char, at + 1)
        at = end === -1 ? source.length + 1 : end + 1
      } else if (char === "{") {
        stack.push({ kind: "js", close: "}" })
        expressionAllowed = true
        at++
      } else if (char === "/" && source[at + 1] === ">") {
        stack.pop()
        at += 2
        elementEnded()
      } else if (char === ">") {
        stack.pop()
        stack.push({ kind: "children", name: frame.name })
        at++
        cut()
      } else at++
      continue
    }

    if (frame?.kind === "children") {
      if (char === "{") {
        stack.push({ kind: "js", close: "}" })
        expressionAllowed = true
        at++
      } else if (char === "<") {
        if (source[at + 1] === "/") {
          const closing = matchAt(CLOSING_TAG, source, at)
          if (closing === undefined) break
          stack.pop()
          at += closing.length
          elementEnded()
        } else openTag()
      } else {
        const rest = source.slice(at).search(/[{<]/)
        at = rest === -1 ? source.length : at + rest
        cut()
      }
      continue
    }

    if (/\s/.test(char)) {
      at++
      if (char === "\n" && stack.length === 0) cut()
      continue
    }
    if (char === "/" && source[at + 1] === "/") {
      const end = source.indexOf("\n", at)
      at = end === -1 ? source.length : end
      continue
    }
    if (char === "/" && source[at + 1] === "*") {
      const end = source.indexOf("*/", at + 2)
      at = end === -1 ? source.length + 1 : end + 2
      continue
    }

    const opensElement = char === "<" && /[A-Za-z>]/.test(source[at + 1] ?? "")
    const inBlock = frame?.kind === "js" && frame.close === "}"
    const startsRoot =
      opensElement && ((stack.length === 0 && afterRoot) || ((stack.length === 0 || inBlock) && startsLine(source, at)))
    if (opensElement && (expressionAllowed || startsRoot)) {
      if (!expressionAllowed) breaks.push(at)
      openTag()
      afterRoot = false
      continue
    }
    afterRoot = false

    const word = matchAt(WORD, source, at)
    if (word !== undefined) {
      awaitsHeader = (HEADER_KEYWORDS.has(word) && source[at - 1] !== ".") || (awaitsHeader && word === "await")
      at += word.length
      expressionAllowed = EXPRESSION_KEYWORDS.has(word)
      continue
    }
    const header = awaitsHeader && char === "("
    awaitsHeader = false
    const number = matchAt(NUMBER, source, at)
    if (number !== undefined) {
      at += number.length
      expressionAllowed = false
      continue
    }
    if (char === '"' || char === "'") {
      at = stringEnd(source, at)
      expressionAllowed = false
    } else if (char === "`") {
      stack.push({ kind: "template" })
      at++
    } else if (char === "/" && expressionAllowed) {
      at = regexEnd(source, at)
      expressionAllowed = false
    } else if (char in CLOSING) {
      stack.push({ kind: "js", close: CLOSING[char]!, header })
      expressionAllowed = true
      at++
    } else if (char === ")" || char === "]" || char === "}") {
      const closed = stack.pop()
      expressionAllowed = char === "}" || (closed?.kind === "js" && closed.header === true)
      at++
      if (stack.at(-1)?.kind === "children") cut()
    } else {
      expressionAllowed = true
      at++
      if (char === ";" && stack.length === 0) cut()
    }
  }
  return { breaks, cuts }
}
