import { createHmac } from "node:crypto"
import { describe, expect, it } from "vitest"
import { newWebhookSecret, readCredential, RELAY_HEADER, TIMESTAMP_TOLERANCE_SECONDS, verify } from "./webhookAuth.ts"

const SPEC_SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
const SPEC_SECONDS = 1614265330
const SPEC_BODY = '{"test": 2432232314}'
const SPEC_HEADERS = {
  "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
  "webhook-timestamp": String(SPEC_SECONDS),
  "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
}

const check = (
  headers: Record<string, string>,
  { secret = SPEC_SECRET, body = SPEC_BODY, seconds = SPEC_SECONDS } = {},
) => {
  const credential = readCredential(headers)
  return credential === null ? null : verify(secret, credential, Buffer.from(body), seconds * 1000)
}

describe("Standard Webhooks signatures", () => {
  it("accepts the specification's published example", () => {
    expect(check(SPEC_HEADERS)).not.toBeNull()
  })

  it("accepts any matching signature in the list and ignores other versions", () => {
    const signature = SPEC_HEADERS["webhook-signature"]
    expect(check({ ...SPEC_HEADERS, "webhook-signature": `v1a,abc v1,AAAA ${signature}` })).not.toBeNull()
    expect(check({ ...SPEC_HEADERS, "webhook-signature": signature.replace("v1,", "v2,") })).toBeNull()
  })

  it("refuses a changed id, timestamp, body or secret", () => {
    expect(check({ ...SPEC_HEADERS, "webhook-id": "msg_other" })).toBeNull()
    expect(check({ ...SPEC_HEADERS, "webhook-timestamp": String(SPEC_SECONDS + 1) })).toBeNull()
    expect(check(SPEC_HEADERS, { body: `${SPEC_BODY} ` })).toBeNull()
    expect(check(SPEC_HEADERS, { secret: newWebhookSecret() })).toBeNull()
  })

  it("refuses a timestamp outside the tolerance in either direction", () => {
    for (const sign of [-1, 1]) {
      expect(check(SPEC_HEADERS, { seconds: SPEC_SECONDS + sign * TIMESTAMP_TOLERANCE_SECONDS })).not.toBeNull()
      expect(check(SPEC_HEADERS, { seconds: SPEC_SECONDS + sign * (TIMESTAMP_TOLERANCE_SECONDS + 1) })).toBeNull()
    }
  })

  it("refuses to split one signature into another id and body", () => {
    const key = Buffer.from(SPEC_SECRET.slice("whsec_".length), "base64")
    const signature = createHmac("sha256", key).update(`msg.${SPEC_SECONDS}.${SPEC_SECONDS}.rest`).digest("base64")
    const headers = { "webhook-timestamp": String(SPEC_SECONDS), "webhook-signature": `v1,${signature}` }
    expect(check({ ...headers, "webhook-id": "msg" }, { body: `${SPEC_SECONDS}.rest` })).not.toBeNull()
    expect(check({ ...headers, "webhook-id": `msg.${SPEC_SECONDS}` }, { body: "rest" })).toBeNull()
  })

  it.each([
    ["no id", { "webhook-id": "" }],
    ["a timestamp that is not a number", { "webhook-timestamp": "NaN" }],
    ["a signature without a version", { "webhook-signature": "g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" }],
    ["an empty signature", { "webhook-signature": "v1," }],
  ])("refuses %s", (_name, change) => {
    expect(check({ ...SPEC_HEADERS, ...change })).toBeNull()
  })

  it("does not fall back to a weaker scheme when the message signature is wrong", () => {
    const github = `sha256=${createHmac("sha256", SPEC_SECRET).update(SPEC_BODY).digest("hex")}`
    expect(check({ "x-hub-signature-256": github })).not.toBeNull()
    expect(check({ ...SPEC_HEADERS, "webhook-signature": "v1,AAAA", "x-hub-signature-256": github })).toBeNull()
  })
})

describe("bearer tokens", () => {
  it("are accepted locally and never through the relay", () => {
    const headers = { authorization: `Bearer ${SPEC_SECRET}` }
    expect(check(headers)).not.toBeNull()
    expect(check({ ...headers, [RELAY_HEADER]: "1" })).toBeNull()
  })
})
