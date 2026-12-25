export const packThreadTags = (entries: readonly (readonly [threadId: string, tag: string | undefined])[]) =>
  entries
    .flatMap(([threadId, tag]) => (tag === undefined ? [] : [`${tag}:${threadId}`]))
    .sort()
    .join(" ")

export const unpackThreadTags = <Tag extends string>(packed: string): ReadonlyMap<string, Tag> =>
  new Map(
    packed === ""
      ? []
      : packed.split(" ").map((entry) => {
          const end = entry.indexOf(":")
          return [entry.slice(end + 1), entry.slice(0, end) as Tag]
        }),
  )
