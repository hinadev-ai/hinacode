const HIDDEN = /(?!\n)[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Bidi_Control}\p{Zl}\p{Zp}\u2800]/gu

export const showHidden = (text: string) =>
  text.replace(HIDDEN, (character) => {
    const code = character.codePointAt(0)!.toString(16)
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`
  })
