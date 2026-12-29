import { expect, test } from "vitest"
import { numberedName, safeFileName } from "./fileTransfer.ts"

test.each([
  ["notes.txt", "notes.txt"],
  ["../../etc/passwd", "passwd"],
  ["C:\\Windows\\win.ini", "win.ini"],
  ["..", "file"],
  ["", "file"],
  ["a\u0000b\nc.txt", "abc.txt"],
  ["photo\u202Egpj.exe", "photogpj.exe"],
  ["half\uD83C.txt", "half.txt"],
  ["CON", "_CON"],
  ["nul.txt", "_nul.txt"],
  ["com1.tar.gz", "_com1.tar.gz"],
  ["console.log", "console.log"],
  ["a:b?.txt", "a_b_.txt"],
  ["trailing. . ", "trailing"],
  [".env", ".env"],
  ["写真 🌸.png", "写真 🌸.png"],
  ["cafe\u0301.txt", "caf\u00e9.txt"],
])("%j is stored as %j", (given, stored) => {
  expect(safeFileName(given)).toBe(stored)
})

test("a long name keeps its extension and fits in 200 bytes", () => {
  const name = safeFileName(`${"写".repeat(300)}.png`)
  expect(name.endsWith(".png")).toBe(true)
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200)
})

test("a taken name gets a number before its extension", () => {
  expect(numberedName("notes.txt", 0)).toBe("notes.txt")
  expect(numberedName("notes.txt", 2)).toBe("notes (2).txt")
  expect(numberedName(".env", 1)).toBe(".env (1)")
})
