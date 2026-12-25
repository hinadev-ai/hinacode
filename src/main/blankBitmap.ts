const BYTES_PER_PIXEL = 4
const CHANNEL_TOLERANCE = 8
const MIN_DRAWN_PIXELS = 100

export const isBlankBitmap = (pixels: Buffer) => {
  let drawn = 0
  for (let at = 0; at < pixels.length; at += BYTES_PER_PIXEL) {
    const differs = [0, 1, 2].some(
      (channel) => Math.abs((pixels[at + channel] ?? 0) - (pixels[channel] ?? 0)) > CHANNEL_TOLERANCE,
    )
    if (differs && ++drawn >= MIN_DRAWN_PIXELS) return false
  }
  return true
}
