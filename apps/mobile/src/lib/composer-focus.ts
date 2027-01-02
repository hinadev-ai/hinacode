export interface ComposerFocus {
  readonly focused: boolean
  readonly keyboard: boolean
  readonly covered: boolean
  readonly open: boolean
  readonly used: boolean
}

export type ComposerFocusEvent =
  | "focus"
  | "blur"
  | "keyboardShown"
  | "keyboardHidden"
  | "settled"
  | "reopen"
  | "covered"
  | "uncovered"

export const restingFocus: ComposerFocus = {
  focused: false,
  keyboard: false,
  covered: false,
  open: false,
  used: false,
}

export function composerFocus(state: ComposerFocus, event: ComposerFocusEvent): ComposerFocus {
  const heldOpen = state.open && state.covered
  switch (event) {
    case "focus":
      return { ...state, focused: true, used: true, open: state.open || state.keyboard }
    case "blur":
      return { ...state, focused: false, open: heldOpen }
    case "keyboardShown":
      return { ...state, keyboard: true, open: state.open || state.focused }
    case "keyboardHidden":
      return { ...state, keyboard: false, open: heldOpen }
    case "settled":
      return { ...state, open: state.focused || heldOpen }
    case "reopen":
      return { ...state, used: true, open: true }
    case "covered":
      return { ...state, covered: true }
    case "uncovered":
      return { ...state, covered: false }
  }
}
