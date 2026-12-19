import type RFB from "@novnc/novnc"
import { characterKeysym } from "../../../shared/keysym.ts"

export interface PasteChord {
  readonly shift: boolean
  readonly meta: boolean
}

interface TextInput {
  readonly compose: (text: string) => void
  readonly caret: () => DOMRect
}

const RETURN = 0xff0d
const TAB = 0xff09
const CONTROL_L = 0xffe3
const ALT_L = 0xffe9
const SUPER_L = 0xffeb
const MAC_COMMAND_KEYSYMS: Readonly<Record<string, number>> = { MetaLeft: ALT_L, MetaRight: SUPER_L }

export const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229

export const typeText = (rfb: RFB, text: string) => {
  for (const character of text.replaceAll("\r\n", "\n")) {
    const codePoint = character.codePointAt(0)!
    if (character === "\n" || character === "\r") rfb.sendKey(RETURN, null)
    else if (character === "\t") rfb.sendKey(TAB, null)
    else if (codePoint >= 0x20 && codePoint !== 0x7f) rfb.sendKey(characterKeysym(character), null)
  }
}

// FIXME: noVNC sends a Mac's Command keys as Alt and Super, and on Windows it holds Control back until the next key
export const pasteIntoVm = (rfb: RFB, text: string, chord: PasteChord | undefined, heldKeys: ReadonlySet<string>) => {
  if (text !== "") rfb.clipboardPasteFrom(text)
  const commands = chord?.meta ? [...heldKeys].flatMap((code) => MAC_COMMAND_KEYSYMS[code] ?? []) : []
  for (const keysym of commands) rfb.sendKey(keysym, null, false)
  rfb.sendKey(CONTROL_L, null, true)
  rfb.sendKey(characterKeysym(chord?.shift ? "V" : "v"), null)
  if (chord === undefined || chord.meta) rfb.sendKey(CONTROL_L, null, false)
  for (const keysym of commands) rfb.sendKey(keysym, null, true)
}

export const attachTextInput = (canvas: HTMLCanvasElement, rfb: RFB, input: TextInput) => {
  const context = new EditContext()
  let composing = false
  const commit = () => {
    const text = context.text
    context.updateText(0, text.length, "")
    context.updateSelection(0, 0)
    typeText(rfb, text)
  }
  const onCompositionStart = () => {
    composing = true
  }
  const onTextUpdate = () => {
    if (composing) input.compose(context.text)
    else commit()
  }
  const onCompositionEnd = () => {
    composing = false
    input.compose("")
    commit()
  }
  const onCharacterBounds = (event: CharacterBoundsUpdateEvent) => {
    const caret = input.caret()
    context.updateControlBounds(caret)
    context.updateSelectionBounds(caret)
    context.updateCharacterBounds(
      event.rangeStart,
      Array.from({ length: event.rangeEnd - event.rangeStart }, () => caret),
    )
  }
  context.addEventListener("compositionstart", onCompositionStart)
  context.addEventListener("textupdate", onTextUpdate)
  context.addEventListener("compositionend", onCompositionEnd)
  context.addEventListener("characterboundsupdate", onCharacterBounds)
  canvas.editContext = context
  return () => {
    context.removeEventListener("compositionstart", onCompositionStart)
    context.removeEventListener("textupdate", onTextUpdate)
    context.removeEventListener("compositionend", onCompositionEnd)
    context.removeEventListener("characterboundsupdate", onCharacterBounds)
    canvas.editContext = null
  }
}
