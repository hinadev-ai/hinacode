import { describe, expect, it } from "vitest"
import { DICTATION_SAMPLE_RATE, fitTranscript, isSilent, splitAtPauses } from "./dictation.ts"

const tone = (seconds: number, level: number) =>
  Float32Array.from({ length: seconds * DICTATION_SAMPLE_RATE }, (_, index) => level * Math.sin(index / 5))

const concat = (...parts: ReadonlyArray<Float32Array>) => {
  const joined = new Float32Array(parts.reduce((length, part) => length + part.length, 0))
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}

describe("splitAtPauses", () => {
  it("keeps a short recording whole", () => {
    const pcm = tone(20, 0.5)
    expect(splitAtPauses(pcm)).toHaveLength(1)
    expect(splitAtPauses(pcm)[0]).toBe(pcm)
  })

  it("cuts a long recording inside the pause, not inside a word", () => {
    const segments = splitAtPauses(concat(tone(18, 0.5), tone(1, 0.001), tone(15, 0.5)))
    expect(segments).toHaveLength(2)
    const cut = segments[0]!.length / DICTATION_SAMPLE_RATE
    expect(cut).toBeGreaterThan(18)
    expect(cut).toBeLessThan(19)
  })

  it("loses no audio and never exceeds what the model can hear, even without a pause", () => {
    const pcm = tone(100, 0.5)
    const segments = splitAtPauses(pcm)
    expect(Buffer.from(concat(...segments).buffer).equals(Buffer.from(pcm.buffer))).toBe(true)
    expect(Math.max(...segments.map((segment) => segment.length))).toBeLessThanOrEqual(25 * DICTATION_SAMPLE_RATE)
  })
})

describe("isSilent", () => {
  it("is true for a quiet room, where the model would make up a word", () => {
    expect(isSilent(tone(5, 0))).toBe(true)
    expect(isSilent(tone(5, 0.008))).toBe(true)
  })

  it("is false for one short word in a quiet recording", () => {
    expect(isSilent(concat(tone(4, 0.001), tone(0.4, 0.1), tone(4, 0.001)))).toBe(false)
  })
})

describe("fitTranscript", () => {
  it.each([
    ["an empty draft", "", "Fix the bug.", "", "Fix the bug."],
    ["after an English word", "Please", "fix the bug.", "", " fix the bug."],
    ["after a sentence", "Done.", "Next one.", "", " Next one."],
    ["after a space", "Please ", "fix it.", "", "fix it."],
    ["after a line break", "- one\n", "two", "", "two"],
    ["before an English word", "", "Please", "fix it", "Please "],
    ["before punctuation", "see ", "the file", ", then", "the file"],
    ["inside an opening bracket", "(", "maybe", ")", "maybe"],
    ["Japanese after Japanese", "これを", "直して。", "", "直して。"],
    ["Chinese between Chinese", "请", "修改", "这个", "修改"],
    ["Japanese after English", "README", "を直して", "", "を直して"],
  ])("fits %s", (_, before, text, after, expected) => {
    expect(fitTranscript(before, text, after)).toBe(expected)
  })
})
