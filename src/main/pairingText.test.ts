import { describe, expect, it } from "vitest"
import type { RemotePairing } from "../shared/domain.ts"
import { encodeKey, generateKeyPair } from "../shared/noise.ts"
import { serveOutput } from "./pairingText.ts"

const pairing: RemotePairing = {
  hosts: ["127.0.0.1"],
  port: 49152,
  relay: null,
  key: encodeKey(generateKeyPair().publicKey),
  secret: "the-one-time-pairing-secret",
}

describe("serveOutput", () => {
  it("keeps the pairing secret out of non-terminal output such as a service log", async () => {
    const text = await serveOutput("/data", pairing, false)
    expect(text).not.toContain(pairing.secret)
    expect(text).toContain("hinacode pair")
  })

  it("prints the pairing block to a terminal", async () => {
    const text = await serveOutput("/data", pairing, true)
    expect(text).toContain(pairing.secret)
    expect(text).toContain("Pair a phone")
  })
})
