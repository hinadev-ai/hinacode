import { DICTATION_SAMPLE_RATE } from "../../shared/dictation.ts"

export interface Microphone {
  readonly level: () => number
  readonly finish: () => Promise<Float32Array<ArrayBuffer>>
  readonly discard: () => void
}

const rootMeanSquare = (samples: Float32Array) =>
  Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)

export const openMicrophone = async (onDisconnect: () => void): Promise<Microphone> => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
  try {
    return record(stream, onDisconnect)
  } catch (cause) {
    for (const track of stream.getTracks()) track.stop()
    throw cause
  }
}

const record = (stream: MediaStream, onDisconnect: () => void): Microphone => {
  const recorder = new MediaRecorder(stream)
  const chunks: Array<Blob> = []
  recorder.addEventListener("dataavailable", ({ data }) => chunks.push(data))
  const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }))
  for (const track of stream.getTracks()) track.addEventListener("ended", onDisconnect, { once: true })

  const context = new AudioContext()
  const analyser = context.createAnalyser()
  context.createMediaStreamSource(stream).connect(analyser)
  const window = new Float32Array(analyser.fftSize)

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    if (recorder.state !== "inactive") recorder.stop()
    for (const track of stream.getTracks()) track.stop()
    void context.close()
  }

  recorder.start()
  return {
    level: () => {
      analyser.getFloatTimeDomainData(window)
      return Math.min(1, rootMeanSquare(window) * 4)
    },
    finish: async () => {
      close()
      await stopped
      const recording = await new Blob(chunks).arrayBuffer()
      try {
        const audio = await new OfflineAudioContext(1, 1, DICTATION_SAMPLE_RATE).decodeAudioData(recording)
        return audio.getChannelData(0)
      } catch (cause) {
        // FIXME: Chromium cannot decode a recording that stopped before its first audio packet, about 60 ms in
        if (cause instanceof DOMException && cause.name === "EncodingError") return new Float32Array()
        throw cause
      }
    },
    discard: close,
  }
}
