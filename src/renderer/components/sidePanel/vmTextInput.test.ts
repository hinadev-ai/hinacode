import type RFB from "@novnc/novnc"
import { expect, test } from "vitest"
import { pasteIntoVm, typeText } from "./vmTextInput.ts"

const CONTROL = 0xffe3
const ALT = 0xffe9
const SUPER = 0xffeb
const V = 0x76

const recorder = () => {
  const sent: Array<string> = []
  const rfb = {
    clipboardPasteFrom: (text: string) => sent.push(`clipboard ${text}`),
    sendKey: (keysym: number, _code: string | null, down?: boolean) =>
      sent.push(`${down === undefined ? "tap" : down ? "down" : "up"} ${keysym.toString(16)}`),
  } as unknown as RFB
  return { rfb, sent }
}

const down = (keysym: number) => `down ${keysym.toString(16)}`
const up = (keysym: number) => `up ${keysym.toString(16)}`
const tap = (keysym: number) => `tap ${keysym.toString(16)}`

test("Control+V leaves Control held for the user's own key release", () => {
  const { rfb, sent } = recorder()
  pasteIntoVm(rfb, "text", { shift: false, meta: false }, new Set(["ControlLeft", "KeyV"]))
  expect(sent).toEqual(["clipboard text", down(CONTROL), tap(V)])
})

test("Control+Shift+V keeps Shift by sending a capital V", () => {
  const { rfb, sent } = recorder()
  pasteIntoVm(rfb, "", { shift: true, meta: false }, new Set(["ControlLeft", "ShiftLeft", "KeyV"]))
  expect(sent).toEqual([down(CONTROL), tap(0x56)])
})

test("a paste from the menu presses and releases Control itself", () => {
  const { rfb, sent } = recorder()
  pasteIntoVm(rfb, "text", undefined, new Set())
  expect(sent).toEqual(["clipboard text", down(CONTROL), tap(V), up(CONTROL)])
})

test("Command+V lifts the held Command keys around Control+V and puts them back", () => {
  const { rfb, sent } = recorder()
  pasteIntoVm(rfb, "text", { shift: false, meta: true }, new Set(["MetaLeft", "MetaRight", "KeyV"]))
  expect(sent).toEqual([
    "clipboard text",
    up(ALT),
    up(SUPER),
    down(CONTROL),
    tap(V),
    up(CONTROL),
    down(ALT),
    down(SUPER),
  ])
})

test("Command+V released before the menu's paste arrives leaves no modifier behind", () => {
  const { rfb, sent } = recorder()
  pasteIntoVm(rfb, "text", { shift: false, meta: true }, new Set())
  expect(sent).toEqual(["clipboard text", down(CONTROL), tap(V), up(CONTROL)])
})

test("typed text becomes keysyms, with line breaks as Return and control characters dropped", () => {
  const { rfb, sent } = recorder()
  typeText(rfb, "a日\r\n\u0007")
  expect(sent).toEqual([tap(0x61), tap(0x10065e5), tap(0xff0d)])
})
