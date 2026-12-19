export const DICTATION_SAMPLE_RATE = 16_000

// FIXME: SenseVoice answers a recording much longer than 30 seconds with garbage, such as a single period
const MAX_SEGMENT = 25 * DICTATION_SAMPLE_RATE
const MIN_SEGMENT = 10 * DICTATION_SAMPLE_RATE
const PAUSE = DICTATION_SAMPLE_RATE / 5

const energy = (pcm: Float32Array) => pcm.reduce((sum, sample) => sum + sample * sample, 0)

const quietestPoint = (pcm: Float32Array) => {
  let quietest = { at: MAX_SEGMENT, energy: Infinity }
  for (let start = MIN_SEGMENT; start + PAUSE <= MAX_SEGMENT; start += PAUSE) {
    const heard = energy(pcm.subarray(start, start + PAUSE))
    if (heard < quietest.energy) quietest = { at: start + PAUSE / 2, energy: heard }
  }
  return quietest.at
}

export const splitAtPauses = (pcm: Float32Array): ReadonlyArray<Float32Array> => {
  const segments: Array<Float32Array> = []
  let rest = pcm
  while (rest.length > MAX_SEGMENT) {
    const cut = quietestPoint(rest)
    segments.push(rest.subarray(0, cut))
    rest = rest.subarray(cut)
  }
  return [...segments, rest]
}

// FIXME: SenseVoice makes up a word for silence. Through Chromium's noise suppression a noisy room stays under 0.006 and quiet speech reaches 0.07
const QUIETEST_SPEECH = 0.02

export const isSilent = (pcm: Float32Array) => {
  for (let start = 0; start < pcm.length; start += PAUSE) {
    const heard = pcm.subarray(start, start + PAUSE)
    if (Math.sqrt(energy(heard) / heard.length) >= QUIETEST_SPEECH) return false
  }
  return true
}

const ENDS_A_SPACED_WORD = /[\p{Script=Latin}\p{N}.!?,:;)\]}'"`]$/u
const STARTS_A_SPACED_WORD = /^[\p{Script=Latin}\p{N}([{]/u

const needsSpace = (left: string, right: string) => ENDS_A_SPACED_WORD.test(left) && STARTS_A_SPACED_WORD.test(right)

export const fitTranscript = (before: string, text: string, after: string) =>
  `${needsSpace(before, text) ? " " : ""}${text}${needsSpace(text, after) ? " " : ""}`
