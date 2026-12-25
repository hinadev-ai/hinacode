const USER_MESSAGE_ID = /^user-(\d{13})-./

export const userMessageIdAt = (writtenAt: number, unique: string) =>
  `user-${String(writtenAt).padStart(13, "0")}-${unique}`

export const isUserMessageId = (id: string) => USER_MESSAGE_ID.test(id)
