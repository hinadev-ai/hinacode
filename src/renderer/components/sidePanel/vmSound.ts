import type { VmAudio, VmAudioEncoding } from "../../../shared/domain.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"

const BUFFER_SECONDS = 0.15
const MAX_QUEUED_SECONDS = 0.5
const POLL_SPACING_MS = 50
const DEFAULT_SAMPLE_RATE = 48_000
const DEFAULT_CHANNELS = 2

const decodeBase64 = (encoded: string): Uint8Array => {
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export const preferredAudioEncoding = async (): Promise<VmAudioEncoding> => {
  if (typeof AudioDecoder !== "function" || typeof EncodedAudioChunk !== "function") return "pcm-s16le"
  try {
    const support = await AudioDecoder.isConfigSupported({
      codec: "opus",
      sampleRate: DEFAULT_SAMPLE_RATE,
      numberOfChannels: DEFAULT_CHANNELS,
    })
    return support.supported ? "opus" : "pcm-s16le"
  } catch {
    return "pcm-s16le"
  }
}

export class VmSound {
  private readonly threadId: string
  private readonly onError: (message: string) => void
  private readonly context = new AudioContext({ latencyHint: "interactive" })
  private encoding: VmAudioEncoding = "opus"
  private decoder: AudioDecoder | undefined
  private decoderFormat: { readonly rate: number; readonly channels: number } | undefined
  private timestampUs = 0
  private after = -1
  private playAt = 0
  private timer: number | undefined
  private disposed = false

  constructor(threadId: string, onError: (message: string) => void) {
    this.threadId = threadId
    this.onError = onError
    void this.context.resume().catch(() => {})
    void this.start()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    window.clearTimeout(this.timer)
    this.closeDecoder()
    void this.context.close().catch(() => {})
  }

  private fail(message: string) {
    if (this.disposed) return
    this.dispose()
    this.onError(message)
  }

  private closeDecoder() {
    if (this.decoder && this.decoder.state !== "closed") {
      try {
        this.decoder.close()
      } catch {
        // FIXME: AudioDecoder.close throws if an error already transitioned it to closed
      }
    }
    this.decoder = undefined
    this.decoderFormat = undefined
  }

  private async start() {
    this.encoding = await preferredAudioEncoding()
    if (this.disposed) return
    void this.poll()
  }

  private async poll() {
    const started = performance.now()
    try {
      const audio = await callPromise("vm.audio", {
        threadId: this.threadId,
        after: this.after,
        encoding: this.encoding,
      })
      if (this.disposed) return
      this.play(audio)
    } catch (error) {
      this.fail(errorMessage(error))
      return
    }
    if (this.disposed) return
    const wait = Math.max(0, POLL_SPACING_MS - (performance.now() - started))
    this.timer = window.setTimeout(() => void this.poll(), wait)
  }

  private play(audio: VmAudio) {
    const last = audio.chunks.at(-1)
    if (!last) return
    this.after = last.sequence
    if (audio.encoding === "opus") {
      this.playOpus(audio)
      return
    }
    this.playPcm(audio)
  }

  private ensureOpusDecoder(rate: number, channels: number): AudioDecoder | undefined {
    if (typeof AudioDecoder !== "function" || typeof EncodedAudioChunk !== "function") {
      this.fail(m.vm_sound_opus_unsupported())
      return undefined
    }
    if (
      this.decoder !== undefined &&
      this.decoder.state === "configured" &&
      this.decoderFormat?.rate === rate &&
      this.decoderFormat.channels === channels
    ) {
      return this.decoder
    }
    this.closeDecoder()
    const decoder = new AudioDecoder({
      output: (audioData) => {
        try {
          if (!this.disposed) this.playAudioData(audioData)
        } catch (cause) {
          this.fail(errorMessage(cause))
        } finally {
          audioData.close()
        }
      },
      error: (cause) => {
        this.fail(errorMessage(cause))
      },
    })
    decoder.configure({
      codec: "opus",
      sampleRate: rate,
      numberOfChannels: channels,
    })
    this.decoder = decoder
    this.decoderFormat = { rate, channels }
    return decoder
  }

  private playOpus({ rate, channels, frameMs, chunks }: VmAudio) {
    const decoder = this.ensureOpusDecoder(rate, channels)
    if (decoder === undefined) return
    const durationUs = frameMs * 1000
    for (const chunk of chunks) {
      const data = decodeBase64(chunk.data)
      if (data.length === 0) continue
      decoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: this.timestampUs,
          duration: durationUs,
          data,
        }),
      )
      this.timestampUs += durationUs
    }
  }

  private playAudioData(audioData: AudioData) {
    const channels = audioData.numberOfChannels
    const frames = audioData.numberOfFrames
    if (channels === 0 || frames === 0) return
    const buffer = this.context.createBuffer(channels, frames, audioData.sampleRate)
    const isPlanar = audioData.format?.endsWith("-planar") ?? false
    if (isPlanar) {
      for (let channel = 0; channel < channels; channel++) {
        audioData.copyTo(buffer.getChannelData(channel), { planeIndex: channel, format: "f32-planar" })
      }
    } else {
      const interleaved = new Float32Array(frames * channels)
      audioData.copyTo(interleaved, { planeIndex: 0, format: "f32" })
      for (let channel = 0; channel < channels; channel++) {
        const target = buffer.getChannelData(channel)
        for (let frame = 0; frame < frames; frame++) target[frame] = interleaved[frame * channels + channel]!
      }
    }
    this.scheduleBuffer(buffer)
  }

  private playPcm({ rate, channels, chunks }: VmAudio) {
    const binary = chunks.map((chunk) => atob(chunk.data)).join("")
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1)
    const frames = Math.floor(samples.length / channels)
    if (frames === 0) return
    const buffer = this.context.createBuffer(channels, frames, rate)
    for (let channel = 0; channel < channels; channel++) {
      const data = buffer.getChannelData(channel)
      for (let frame = 0; frame < frames; frame++) data[frame] = samples[frame * channels + channel]! / 32768
    }
    this.scheduleBuffer(buffer)
  }

  private scheduleBuffer(buffer: AudioBuffer) {
    const now = this.context.currentTime
    if (this.playAt < now) this.playAt = now + BUFFER_SECONDS
    if (this.playAt > now + MAX_QUEUED_SECONDS) return
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    source.start(this.playAt)
    this.playAt += buffer.duration
  }
}
