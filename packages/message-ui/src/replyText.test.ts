import { expect, test } from "vitest"
import { readableReply } from "./replyText.ts"

test.each([
  ["zero-width", "Ok\u200B\u200C\u200D\u2060\uFEFF.", "Ok."],
  ["bidirectional", "a\u202Eb\u202C \u2066c\u2069\u200E\u200F\u061C", "ab c"],
  ["tag", "Ok\u{E0001}\u{E0064}\u{E0065}\u{E006C}", "Ok"],
  ["soft hyphen, filler and joiner", "a\u00AD\u3164\u115F\uFFA0\u034Fb\u180E", "ab"],
  ["variation selector", "a\uFE0F\u{E0121}1\uFE0E", "a1"],
  ["control", "a\u0000\u0007\u001B[8mb\u0085c", "a[8mb\nc"],
  ["unpaired surrogate", "a\uD83D", "a\uFFFD"],
  ["emoji followed by a hidden tag", "\u{1F600}\u{E0061}\u200D", "\u{1F600}"],
])("removes %s characters", (_name, text, shown) => {
  expect(readableReply(text)).toBe(shown)
})

test.each([
  ["emoji", "👨‍👩‍👧 👍🏽 ❤️ 1️⃣ 🇯🇵 🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F} 👩🏽‍💻 ☎︎ 👁‍🗨"],
  ["Japanese", "「葛\u{E0100}城」さんに　送ってください。ﾊﾟｿｺﾝ"],
  ["Chinese", "請把這個版本發佈到測試環境，謝謝！"],
  ["Arabic", "أَرْسِلْ التقرير، من فضلك؟ ١٢٣"],
  ["Persian", "می\u200Cخواهم کتاب\u200Cها را ببینم"],
  ["Hebrew", "שלח את הדוח v2.4 (סופי)"],
  ["Hindi", "क्\u200Dष और क्\u200Cष"],
  ["Korean", "보고서를 보내 주세요"],
  ["code", "Run this:\n\n\tif (a) {\n\t\tb()\n\t}\n\nThen stop."],
])("leaves %s alone", (_name, text) => {
  expect(readableReply(text)).toBe(text)
})

test("collapses long blank runs of every kind", () => {
  expect(readableReply(`a${"\n".repeat(80)}b`)).toBe("a\n\nb")
  expect(readableReply(`a${"\r\n\u200B\u3000\t".repeat(80)}b`)).toBe("a\n\n\u3000\tb")
  expect(readableReply(`a${"\u2028".repeat(80)}b`)).toBe("a\n\nb")
  expect(readableReply(`a${" \u00A0\u2800".repeat(80)}b`)).toBe("a b")
  expect(readableReply("  \n a \n\n")).toBe("a")
})

test("cleaning twice changes nothing more", () => {
  const text = `a\u200B\n\u2060\n\u{E0061}\n${" ".repeat(30)}\u{1F468}\u2060\u200D\u{1F469}`
  expect(readableReply(readableReply(text))).toBe(readableReply(text))
})
