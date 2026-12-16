export type DayBucket =
  | { readonly kind: "today" | "yesterday" | "week" | "month" }
  | { readonly kind: "older"; readonly year: number; readonly month: number }

const dayMs = 24 * 60 * 60 * 1000

const startOfDay = (time: number) => {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

const calendarDaysBetween = (earlier: number, later: number) =>
  Math.round((startOfDay(later) - startOfDay(earlier)) / dayMs)

export function bucketOf(time: number, now: number): DayBucket {
  const days = calendarDaysBetween(time, now)
  if (days <= 0) return { kind: "today" }
  if (days === 1) return { kind: "yesterday" }
  if (days < 7) return { kind: "week" }
  if (days < 30) return { kind: "month" }
  const date = new Date(time)
  return { kind: "older", year: date.getFullYear(), month: date.getMonth() }
}

const keyOf = (bucket: DayBucket) => (bucket.kind === "older" ? `older-${bucket.year}-${bucket.month}` : bucket.kind)

export function groupByDay<T>(newestFirst: ReadonlyArray<T>, dateOf: (item: T) => string, now: number) {
  const groups: Array<{ key: string; bucket: DayBucket; items: Array<T> }> = []
  for (const item of newestFirst) {
    const bucket = bucketOf(Date.parse(dateOf(item)), now)
    const key = keyOf(bucket)
    const last = groups.at(-1)
    if (last?.key === key) last.items.push(item)
    else groups.push({ key, bucket, items: [item] })
  }
  return groups
}
