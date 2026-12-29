const JOINING_SCRIPTS = [
  "Arabic",
  "Syriac",
  "Devanagari",
  "Bengali",
  "Gurmukhi",
  "Gujarati",
  "Oriya",
  "Tamil",
  "Telugu",
  "Kannada",
  "Malayalam",
  "Sinhala",
]
  .map((script) => String.raw`\p{Script_Extensions=${script}}`)
  .join("")

const PICTURE = String.raw`\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?`

const MEANINGFUL = [
  String.raw`\p{RGI_Emoji}`,
  String.raw`${PICTURE}(?:\u200D${PICTURE})+`,
  String.raw`\p{Extended_Pictographic}[\uFE0E\uFE0F]`,
  String.raw`\p{Script=Han}[\uFE00-\uFE02\u{E0100}-\u{E011F}]`,
  String.raw`[${JOINING_SCRIPTS}][\u200C\u200D]`,
].join("|")

const INVISIBLE = new RegExp(
  String.raw`(${MEANINGFUL})|[[\p{Default_Ignorable_Code_Point}\p{Cc}\uFFF9-\uFFFB\u{1D159}]--[\n\t]]`,
  "gv",
)

export const readableReply = (text: string) =>
  text
    .toWellFormed()
    .replaceAll(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n")
    .replaceAll(INVISIBLE, (_match, meaningful?: string) => meaningful ?? "")
    .replaceAll("\u2800", " ")
    .replaceAll(/[\p{Zs}\t]{24,}/gu, " ")
    .replaceAll(/\n(?:[\p{Zs}\t]*\n){2,}/gu, "\n\n")
    .trim()
