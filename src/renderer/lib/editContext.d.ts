// FIXME: TypeScript's DOM types do not include EditContext yet
interface TextUpdateEvent extends Event {
  readonly text: string
}

interface CharacterBoundsUpdateEvent extends Event {
  readonly rangeStart: number
  readonly rangeEnd: number
}

interface EditContextEventMap {
  textupdate: TextUpdateEvent
  characterboundsupdate: CharacterBoundsUpdateEvent
  compositionstart: Event
  compositionend: Event
}

declare class EditContext extends EventTarget {
  readonly text: string
  updateText(rangeStart: number, rangeEnd: number, text: string): void
  updateSelection(start: number, end: number): void
  updateControlBounds(bounds: DOMRect): void
  updateSelectionBounds(bounds: DOMRect): void
  updateCharacterBounds(rangeStart: number, bounds: ReadonlyArray<DOMRect>): void
  addEventListener<K extends keyof EditContextEventMap>(
    type: K,
    listener: (event: EditContextEventMap[K]) => void,
  ): void
  removeEventListener<K extends keyof EditContextEventMap>(
    type: K,
    listener: (event: EditContextEventMap[K]) => void,
  ): void
}

interface HTMLElement {
  editContext: EditContext | null
}
