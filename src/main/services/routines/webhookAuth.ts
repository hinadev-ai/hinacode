import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export const RELAY_HEADER = "x-hinacode-relay"

const SECRET_PREFIX = "whsec_"
const BODY_SIGNATURE_HEADERS = ["x-hinacode-signature", "x-hub-signature-256"] as const
export const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60

type Headers = Readonly<Record<string, string | undefined>>

type Credential =
  | { readonly kind: "message"; readonly id: string; readonly timestamp: string; readonly signatures: string }
  | { readonly kind: "body"; readonly signature: string }
  | { readonly kind: "bearer"; readonly token: string; readonly idempotencyKey: string | null }

export const newWebhookSecret = () => `${SECRET_PREFIX}${randomBytes(32).toString("base64")}`

const present = (value: string | undefined) => (value === undefined || value === "" ? undefined : value)

export const readCredential = (headers: Headers): Credential | null => {
  const signatures = present(headers["webhook-signature"])
  if (signatures !== undefined) {
    const id = present(headers["webhook-id"])
    const timestamp = headers["webhook-timestamp"]
    if (id === undefined || id.includes(".") || timestamp === undefined || !/^\d{1,12}$/.test(timestamp)) return null
    return { kind: "message", id, timestamp, signatures }
  }
  const signature = BODY_SIGNATURE_HEADERS.map((name) => present(headers[name])).find((value) => value !== undefined)
  if (signature !== undefined) return { kind: "body", signature }
  const authorization = headers["authorization"]
  if (!authorization?.startsWith("Bearer ") || headers[RELAY_HEADER] !== undefined) return null
  return {
    kind: "bearer",
    token: authorization.slice("Bearer ".length),
    idempotencyKey: present(headers["idempotency-key"]) ?? null,
  }
}

const sameBytes = (actual: Buffer, expected: Buffer) =>
  actual.length === expected.length && timingSafeEqual(actual, expected)

const bodySignatureMatches = (secret: string, body: Uint8Array, signature: string) => {
  const hex = /^sha256=([0-9a-f]{64})$/i.exec(signature)?.[1]
  return hex !== undefined && sameBytes(Buffer.from(hex, "hex"), createHmac("sha256", secret).update(body).digest())
}

const messageSignatureMatches = (
  secret: string,
  body: Uint8Array,
  { id, timestamp, signatures }: Extract<Credential, { kind: "message" }>,
  nowMs: number,
) => {
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > TIMESTAMP_TOLERANCE_SECONDS) return false
  const key = Buffer.from(secret.slice(SECRET_PREFIX.length), "base64")
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(body).digest()
  return signatures
    .split(" ")
    .some((entry) => entry.startsWith("v1,") && sameBytes(Buffer.from(entry.slice("v1,".length), "base64"), expected))
}

const deliveryKey = (kind: Credential["kind"], identity: string | Uint8Array) =>
  createHash("sha256").update(`${kind}:`).update(identity).digest("base64url")

export type Verified = { readonly deliveryKey: string | null }

export const verify = (secret: string, credential: Credential, body: Uint8Array, nowMs: number): Verified | null => {
  switch (credential.kind) {
    case "message":
      return messageSignatureMatches(secret, body, credential, nowMs)
        ? { deliveryKey: deliveryKey("message", credential.id) }
        : null
    case "body":
      return bodySignatureMatches(secret, body, credential.signature)
        ? { deliveryKey: deliveryKey("body", body) }
        : null
    case "bearer": {
      if (!sameBytes(Buffer.from(credential.token), Buffer.from(secret))) return null
      const { idempotencyKey } = credential
      return { deliveryKey: idempotencyKey === null ? null : deliveryKey("bearer", idempotencyKey) }
    }
  }
}
