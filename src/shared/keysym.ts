// FIXME: Latin-1 characters are their own keysym; Xvnc adds any other Unicode keysym to its keymap
export const characterKeysym = (character: string) => {
  const codePoint = character.codePointAt(0)!
  return (codePoint >= 0x20 && codePoint <= 0x7e) || (codePoint >= 0xa0 && codePoint <= 0xff)
    ? codePoint
    : 0x01000000 + codePoint
}
