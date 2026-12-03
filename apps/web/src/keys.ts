import { decodeKey, encodeKey, generateKeyPair, type KeyPair, keyPairFromSecret } from "../../../src/shared/noise.ts"

const DEVICE_KEY = "hinacode.deviceKey"

export const deviceKey = (): KeyPair => {
  const stored = decodeKey(localStorage.getItem(DEVICE_KEY) ?? "")
  if (stored !== null) return keyPairFromSecret(stored)
  const created = generateKeyPair()
  localStorage.setItem(DEVICE_KEY, encodeKey(created.secretKey))
  return created
}
