export type Lines = ReadonlyMap<number, ReadonlyArray<string>>

type Pair = { readonly from: number; readonly to: number }

const keyOf = (line: ReadonlyArray<string> | undefined) => JSON.stringify(line ?? [])
const labelOf = (line: ReadonlyArray<string> | undefined) => line?.[0] ?? ""

const longestRising = (pairs: ReadonlyArray<Pair>): ReadonlyArray<Pair> => {
  const ends: number[] = []
  const previous: Array<number | undefined> = []
  for (const [position, { to }] of pairs.entries()) {
    let low = 0
    let high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (pairs[ends[middle]!]!.to < to) low = middle + 1
      else high = middle
    }
    previous.push(low === 0 ? undefined : ends[low - 1])
    ends[low] = position
  }
  const rising: Pair[] = []
  for (let position = ends.at(-1); position !== undefined; position = previous[position]) rising.push(pairs[position]!)
  return rising.toReversed()
}

const uniqueIn = (lines: Lines, after: number, before: number, textOf: typeof keyOf) => {
  const places = new Map<string, number | null>()
  for (const [index, line] of lines) {
    if (index <= after || index >= before) continue
    const text = textOf(line)
    places.set(text, places.has(text) ? null : index)
  }
  return places
}

const pairUnique = (base: Lines, remote: Lines, pairs: ReadonlyArray<Pair>, textOf: typeof keyOf) =>
  pairs.flatMap((pair, position) => {
    const next = pairs[position + 1]
    if (next !== undefined && next.from - pair.from === next.to - pair.to) return [pair]
    const places = uniqueIn(remote, pair.to, next?.to ?? Infinity, textOf)
    const found = [...uniqueIn(base, pair.from, next?.from ?? Infinity, textOf)].flatMap(([text, from]) => {
      const to = places.get(text)
      return from === null || to === undefined || to === null ? [] : [{ from, to }]
    })
    return [pair, ...longestRising(found.toSorted((left, right) => left.from - right.from))]
  })

const shiftOf = (pair: Pair | undefined) => (pair === undefined ? undefined : pair.to - pair.from)

const atShifts = (pairs: ReadonlyArray<Pair>) =>
  pairs.filter((pair, position) => {
    const shift = shiftOf(pair)
    return position === 0 || shiftOf(pairs[position - 1]) !== shift || shiftOf(pairs[position + 1]) !== shift
  })

export const alignLines = (base: Lines, remote: Lines): ((index: number) => number | null) => {
  const pairs = atShifts(
    [keyOf, labelOf].reduce<ReadonlyArray<Pair>>(
      (found, textOf) => pairUnique(base, remote, found, textOf),
      [{ from: -1, to: -1 }],
    ),
  )
  const isSame = (from: number, to: number) => keyOf(base.get(from)) === keyOf(remote.get(to))

  return (index) => {
    const position = pairs.findLastIndex(({ from }) => from <= index)
    const start = pairs[position]!
    const end = pairs[position + 1]
    const kept = start.to + index - start.from
    if (index === start.from) return kept
    if (end === undefined) return base.has(index) && !remote.has(kept) ? null : kept
    if (end.from - start.from === end.to - start.to) return kept

    let { from, to } = start
    while (from + 1 < end.from && to + 1 < end.to && isSame(from + 1, to + 1)) {
      from += 1
      to += 1
    }
    if (index <= from) return kept
    let { from: lastFrom, to: lastTo } = end
    while (lastFrom - 1 > from && lastTo - 1 > to && isSame(lastFrom - 1, lastTo - 1)) {
      lastFrom -= 1
      lastTo -= 1
    }
    if (index >= lastFrom) return end.to - (end.from - index)
    return kept < lastTo ? kept : null
  }
}
