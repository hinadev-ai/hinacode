import { createSession, type UiElement, type UiPayload, type UiState } from "@hinacode/message-ui"

export interface Prompt {
  readonly id: string
  readonly language: string
  readonly expect: "ui" | "reply" | "markdown"
  readonly baseline: boolean
  readonly prompt: string
  readonly probe?: {
    readonly set: { readonly type: ReadonlyArray<string>; readonly label: string; readonly value: number }
    readonly shows: string
  }
}

export interface Grade {
  readonly blocks: number
  readonly formatFits: boolean
  readonly parsesAndRuns: boolean | null
  readonly allowedOnly: boolean | null
  readonly controls: number
  readonly controlsThatWork: number
  readonly offersReply: boolean | null
  readonly probe: boolean | null
  readonly firstControlAt: number | null
  readonly problems: ReadonlyArray<string>
}

const BLOCK = /^```ui[ \t]*\n([\s\S]*?)^```[ \t]*$/gm
const STREAM_STEP = 20
const EXPLORE_STEPS = 400

const flat = (elements: ReadonlyArray<UiElement>): ReadonlyArray<UiElement> =>
  elements.flatMap((element) => [element, ...flat(element.children)])
const usable = (state: UiState) =>
  flat(state.view.elements).filter(
    (element) => element.events.length > 0 && !("disabled" in element.props && element.props.disabled === true),
  )

const trial = (element: UiElement): UiPayload => {
  switch (element.type) {
    case "checkbox":
      return { checked: element.props.checked !== true }
    case "slider": {
      const { value, min = 0, max = 100 } = element.props
      return { value: value === max ? min : max }
    }
    case "select": {
      const values = (element.props.options ?? []).map((option) => (typeof option === "object" ? option.value : option))
      return { value: values.find((value) => value !== (element.props.value ?? values[0])) ?? "" }
    }
    case "carousel":
      return { value: ((element.props.value ?? 0) + 1) % Math.max(1, element.children.length) }
    case "input": {
      const { type, value } = element.props
      const text = type === "number" ? "7" : type === "date" ? "2027-01-15" : "zzz"
      return { value: typeof value === "number" && type === "number" ? 7 : text }
    }
    default:
      return {}
  }
}

const withSession = async <A>(
  source: string,
  run: (state: UiState, session: Awaited<ReturnType<typeof createSession>>) => A,
) => {
  const session = await createSession()
  try {
    return run(session.update(source, { complete: true }), session)
  } finally {
    session.dispose()
  }
}

const eventOf = (element: UiElement) => element.events[0] ?? "onClick"

const nextRandom = (seed: number) => (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0

const explore = (source: string) =>
  withSession(source, (shown, session) => {
    const worked = new Set<string>()
    const errors = new Set<string>()
    let replied = false
    let current: UiState = shown
    let seed = 1
    const press = (element: UiElement) => {
      const next = session.dispatch(element.id, eventOf(element), trial(element))
      if (next.error !== null) errors.add(`Using <${element.type}>: ${next.error}`)
      else if (next.reply !== null || JSON.stringify(next.view) !== JSON.stringify(current.view)) worked.add(element.id)
      replied ||= next.reply !== null
      current = next
    }
    for (const { id } of usable(shown)) {
      const element = usable(current).find((candidate) => candidate.id === id)
      if (element !== undefined) press(element)
    }
    for (let step = 0; step < EXPLORE_STEPS; step++) {
      const choices = usable(current)
      if (choices.length === 0) break
      seed = nextRandom(seed)
      press(choices[(seed >>> 16) % choices.length]!)
    }
    return { worked, errors, replied }
  })

const checkProbe = (source: string, probe: NonNullable<Prompt["probe"]>) =>
  withSession(source, (state, session) => {
    const target = usable(state).find(
      (element) =>
        probe.set.type.includes(element.type) &&
        "label" in element.props &&
        new RegExp(probe.set.label, "i").test(element.props.label ?? ""),
    )
    if (target === undefined) return false
    const { value } = probe.set
    const typed = target.type === "input" && typeof target.props.value !== "number"
    const next = session.dispatch(target.id, eventOf(target), { value: typed ? String(value) : value })
    const shown = JSON.stringify(next.view)
    const wasSet = "value" in target.props && Number(target.props.value) === value
    const reacted = wasSet || shown !== JSON.stringify(state.view)
    return next.error === null && reacted && new RegExp(probe.shows).test(shown)
  })

const firstControl = async (text: string, block: { readonly source: string; readonly start: number }) => {
  const session = await createSession()
  try {
    for (let length = STREAM_STEP; length < block.source.length + STREAM_STEP; length += STREAM_STEP) {
      const state = session.update(block.source.slice(0, length), { complete: length >= block.source.length })
      if (usable(state).length > 0) return Math.min(1, (block.start + length) / text.length)
    }
    return null
  } finally {
    session.dispose()
  }
}

export const blocksIn = (text: string) =>
  [...text.matchAll(BLOCK)].map((match) => ({
    source: match[1] ?? "",
    start: match.index + match[0].indexOf("\n") + 1,
  }))

export const gradeReply = async (text: string, prompt: Pick<Prompt, "expect" | "probe">): Promise<Grade> => {
  const blocks = blocksIn(text)
  const problems: Array<string> = []
  let runs = true
  let allowed = true
  let controls = 0
  let works = 0
  let replies = false
  for (const { source } of blocks) {
    const state = await withSession(source, (shown) => shown)
    if (state.error !== null) problems.push(state.error)
    runs &&= state.error === null && state.view.elements.length > 0
    allowed &&= state.view.issues.length === 0
    problems.push(...state.view.issues)
    for (const control of flat(state.view.elements)) {
      if (["input", "checkbox", "select", "slider"].includes(control.type) && control.events.length === 0) {
        controls++
        problems.push(`<${control.type}> ignores the user.`)
      }
    }
    const { worked, errors, replied } = await explore(source)
    const shown = usable(state)
    controls += shown.length
    works += shown.filter(({ id }) => worked.has(id)).length
    problems.push(...errors)
    replies ||= replied
  }
  const [first] = blocks
  const has = first !== undefined
  return {
    blocks: blocks.length,
    formatFits: (prompt.expect === "markdown") !== has,
    parsesAndRuns: has ? runs : null,
    allowedOnly: has ? allowed : null,
    controls,
    controlsThatWork: works,
    offersReply: has && prompt.expect === "reply" ? replies : null,
    probe:
      has && prompt.probe !== undefined
        ? (await Promise.all(blocks.map(({ source }) => checkProbe(source, prompt.probe!)))).some(Boolean)
        : null,
    firstControlAt: has ? await firstControl(text, first) : null,
    problems: [...new Set(problems)],
  }
}
