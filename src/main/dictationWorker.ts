import { createRequire } from "node:module"
import { join } from "node:path"
import { DICTATION_SAMPLE_RATE, fitTranscript, isSilent, splitAtPauses } from "../shared/dictation.ts"

interface Stream {
  acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void
}

interface Recognizer {
  createStream(): Stream
  decode(stream: Stream): void
  getResult(stream: Stream): { readonly text: string }
}

export type TranscribeReply = { readonly text: string } | { readonly error: string }

const require = createRequire(import.meta.url)
// FIXME: the CommonJS package has no types
const { OfflineRecognizer } = require("sherpa-onnx-node") as { OfflineRecognizer: new (config: object) => Recognizer }

const [, , modelFolder = ""] = process.argv
const recognizer = new OfflineRecognizer({
  modelConfig: {
    senseVoice: { model: join(modelFolder, "model.int8.onnx"), useInverseTextNormalization: 1 },
    tokens: join(modelFolder, "tokens.txt"),
    numThreads: 2,
    provider: "cpu",
  },
})

const transcribe = (samples: Float32Array) => {
  if (isSilent(samples)) return ""
  const stream = recognizer.createStream()
  stream.acceptWaveform({ sampleRate: DICTATION_SAMPLE_RATE, samples })
  recognizer.decode(stream)
  return recognizer.getResult(stream).text.trim()
}

const answer = (pcm: Float32Array): TranscribeReply => {
  try {
    return {
      text: splitAtPauses(pcm)
        .map(transcribe)
        .reduce((before, text) => before + fitTranscript(before, text, ""), ""),
    }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) }
  }
}

process.parentPort.on("message", ({ data, ports: [reply] }) => reply?.postMessage(answer(data as Float32Array)))
process.parentPort.postMessage("ready")
