import { blend, clampChroma, converter, formatHex, wcagContrast } from "culori"

const LIGHTNESS_STEP = 0.01

const toOklch = converter("oklch")

export const readableColor = (color: string, background: string, minimum: number): string => {
  const flat = toOklch(blend([background, color]))
  const towardWhite = wcagContrast("#fff", background) > wcagContrast("#000", background)
  const step = towardWhite ? LIGHTNESS_STEP : -LIGHTNESS_STEP
  let { l } = flat
  let result = formatHex(flat)
  while (wcagContrast(result, background) < minimum && (towardWhite ? l < 1 : l > 0)) {
    l += step
    result = formatHex(clampChroma({ ...flat, l }, "oklch"))
  }
  return result
}
