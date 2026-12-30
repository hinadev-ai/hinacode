import { chacha20poly1305 } from "@noble/ciphers/chacha.js"
import { x25519 } from "@noble/curves/ed25519.js"
import { hkdf } from "@noble/hashes/hkdf.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { Result } from "effect"
import { Base64Url } from "effect/encoding"

export { equalBytes as sameBytes } from "@noble/ciphers/utils.js"

export const REMOTE_PROLOGUE = utf8ToBytes("hinacode remote 2")

const PROTOCOL_NAME = utf8ToBytes("Noise_IK_25519_ChaChaPoly_SHA256")
const KEY_BYTES = 32
const TAG_BYTES = 16
const MAX_HANDSHAKE_MESSAGE_BYTES = 65535
const APPROVAL_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const UINT32_MOD = 0x100000000

const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
])
const X25519_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00])

export interface KeyPair {
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
}

export interface Channel {
  readonly handshakeHash: Uint8Array
  encrypt(plaintext: Uint8Array): Uint8Array
  decrypt(ciphertext: Uint8Array): Uint8Array
}

export interface NoiseBackend {
  readonly name: "native" | "noble"
  readonly generateKeyPair: () => KeyPair
  readonly publicKeyFromSecret: (secretKey: Uint8Array) => Uint8Array
  readonly dh: (secretKey: Uint8Array, remotePublicKey: Uint8Array) => Uint8Array
  readonly encrypt: (
    key: Uint8Array,
    nonce: Uint8Array,
    plaintext: Uint8Array,
    associatedData?: Uint8Array,
  ) => Uint8Array
  readonly decrypt: (
    key: Uint8Array,
    nonce: Uint8Array,
    ciphertext: Uint8Array,
    associatedData?: Uint8Array,
  ) => Uint8Array
}

interface NativeKeyObject {
  export(options: { readonly format: "der"; readonly type: "pkcs8" | "spki" }): Uint8Array
}

interface NativeCipher {
  setAAD(buffer: Uint8Array): void
  update(data: Uint8Array): Uint8Array
  final(): Uint8Array
  getAuthTag(): Uint8Array
}

interface NativeDecipher {
  setAAD(buffer: Uint8Array): void
  setAuthTag(buffer: Uint8Array): void
  update(data: Uint8Array): Uint8Array
  final(): Uint8Array
}

interface NativeCryptoModule {
  readonly getCiphers: () => ReadonlyArray<string>
  readonly createCipheriv: (
    algorithm: "chacha20-poly1305",
    key: Uint8Array,
    iv: Uint8Array,
    options: { readonly authTagLength: number },
  ) => NativeCipher
  readonly createDecipheriv: (
    algorithm: "chacha20-poly1305",
    key: Uint8Array,
    iv: Uint8Array,
    options: { readonly authTagLength: number },
  ) => NativeDecipher
  readonly generateKeyPairSync: (type: "x25519") => {
    readonly publicKey: NativeKeyObject
    readonly privateKey: NativeKeyObject
  }
  readonly createPrivateKey: (input: {
    readonly key: Uint8Array
    readonly format: "der"
    readonly type: "pkcs8"
  }) => NativeKeyObject
  readonly createPublicKey: (
    input:
      | NativeKeyObject
      | {
          readonly key: Uint8Array
          readonly format: "der"
          readonly type: "spki"
        },
  ) => NativeKeyObject
  readonly diffieHellman: (options: {
    readonly privateKey: NativeKeyObject
    readonly publicKey: NativeKeyObject
  }) => Uint8Array
}

const isNativeCryptoModule = (value: unknown): value is NativeCryptoModule => {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate["getCiphers"] === "function" &&
    typeof candidate["createCipheriv"] === "function" &&
    typeof candidate["createDecipheriv"] === "function" &&
    typeof candidate["generateKeyPairSync"] === "function" &&
    typeof candidate["createPrivateKey"] === "function" &&
    typeof candidate["createPublicKey"] === "function" &&
    typeof candidate["diffieHellman"] === "function"
  )
}

const loadNativeCrypto = (): NativeCryptoModule | null => {
  const getBuiltinModule = (
    globalThis as {
      readonly process?: {
        readonly getBuiltinModule?: (id: string) => unknown
      }
    }
  ).process?.getBuiltinModule
  if (typeof getBuiltinModule !== "function") return null
  const loaded = getBuiltinModule("node:crypto")
  return isNativeCryptoModule(loaded) && loaded.getCiphers().includes("chacha20-poly1305") ? loaded : null
}

const toUint8Array = (bytes: Uint8Array): Uint8Array =>
  bytes.constructor === Uint8Array ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const assertNonZero = (bytes: Uint8Array) => {
  let acc = 0
  for (let i = 0; i < bytes.length; i++) acc |= bytes[i]!
  if (acc === 0) throw new Error("Noise: low-order X25519 public key")
}

const buildNativeBackend = (nodeCrypto: NativeCryptoModule): NoiseBackend => {
  const toPrivateKey = (secretKey: Uint8Array) => {
    if (secretKey.length !== KEY_BYTES) throw new Error(`Noise: secret key must be ${KEY_BYTES} bytes`)
    const der = new Uint8Array(X25519_PKCS8_PREFIX.length + KEY_BYTES)
    der.set(X25519_PKCS8_PREFIX, 0)
    der.set(secretKey, X25519_PKCS8_PREFIX.length)
    return nodeCrypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" })
  }

  const toPublicKey = (publicKey: Uint8Array) => {
    if (publicKey.length !== KEY_BYTES) throw new Error(`Noise: public key must be ${KEY_BYTES} bytes`)
    const der = new Uint8Array(X25519_SPKI_PREFIX.length + KEY_BYTES)
    der.set(X25519_SPKI_PREFIX, 0)
    der.set(publicKey, X25519_SPKI_PREFIX.length)
    return nodeCrypto.createPublicKey({ key: der, format: "der", type: "spki" })
  }

  return {
    name: "native",
    generateKeyPair: () => {
      const generated = nodeCrypto.generateKeyPairSync("x25519")
      const pubDer = generated.publicKey.export({ format: "der", type: "spki" })
      const privDer = generated.privateKey.export({ format: "der", type: "pkcs8" })
      return {
        publicKey: new Uint8Array(pubDer.subarray(pubDer.length - KEY_BYTES)),
        secretKey: new Uint8Array(privDer.subarray(privDer.length - KEY_BYTES)),
      }
    },
    publicKeyFromSecret: (secretKey) => {
      const pubDer = nodeCrypto.createPublicKey(toPrivateKey(secretKey)).export({ format: "der", type: "spki" })
      return new Uint8Array(pubDer.subarray(pubDer.length - KEY_BYTES))
    },
    dh: (secretKey, remotePublicKey) => {
      const shared = toUint8Array(
        nodeCrypto.diffieHellman({
          privateKey: toPrivateKey(secretKey),
          publicKey: toPublicKey(remotePublicKey),
        }),
      )
      assertNonZero(shared)
      return shared
    },
    encrypt: (key, nonce, plaintext, associatedData) => {
      const cipher = nodeCrypto.createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_BYTES })
      if (associatedData !== undefined && associatedData.length > 0) cipher.setAAD(associatedData)
      const body = cipher.update(plaintext)
      const tail = cipher.final()
      const tag = cipher.getAuthTag()
      const output = new Uint8Array(body.length + tail.length + TAG_BYTES)
      output.set(body, 0)
      if (tail.length > 0) output.set(tail, body.length)
      output.set(tag, body.length + tail.length)
      return output
    },
    decrypt: (key, nonce, ciphertext, associatedData) => {
      if (ciphertext.length < TAG_BYTES) throw new Error("Noise: ciphertext too short")
      const bodyEnd = ciphertext.length - TAG_BYTES
      const decipher = nodeCrypto.createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_BYTES })
      if (associatedData !== undefined && associatedData.length > 0) decipher.setAAD(associatedData)
      decipher.setAuthTag(ciphertext.subarray(bodyEnd))
      const body = decipher.update(ciphertext.subarray(0, bodyEnd))
      const tail = decipher.final()
      if (tail.length === 0) return toUint8Array(body)
      const output = new Uint8Array(body.length + tail.length)
      output.set(body, 0)
      output.set(tail, body.length)
      return output
    },
  }
}

export const nobleBackend: NoiseBackend = {
  name: "noble",
  generateKeyPair: () => {
    const secretKey = x25519.utils.randomSecretKey()
    return { publicKey: x25519.getPublicKey(secretKey), secretKey }
  },
  publicKeyFromSecret: (secretKey) => x25519.getPublicKey(secretKey),
  dh: (secretKey, remotePublicKey) => {
    const shared = x25519.getSharedSecret(secretKey, remotePublicKey)
    assertNonZero(shared)
    return shared
  },
  encrypt: (key, nonce, plaintext, associatedData) => chacha20poly1305(key, nonce, associatedData).encrypt(plaintext),
  decrypt: (key, nonce, ciphertext, associatedData) => chacha20poly1305(key, nonce, associatedData).decrypt(ciphertext),
}

const detectedNative = loadNativeCrypto()
export const nativeBackend: NoiseBackend | null = detectedNative === null ? null : buildNativeBackend(detectedNative)
export const defaultBackend: NoiseBackend = nativeBackend ?? nobleBackend

const writeNonce = (view: DataView, counter: number) => {
  view.setUint32(4, counter % UINT32_MOD, true)
  view.setUint32(8, Math.floor(counter / UINT32_MOD), true)
}

type CipherState = ReturnType<typeof cipherState>

const cipherState = (key: Uint8Array, backend: NoiseBackend) => {
  let counter = 0
  const nonce = new Uint8Array(12)
  const nonceView = new DataView(nonce.buffer)
  return {
    encrypt(plaintext: Uint8Array, associatedData?: Uint8Array) {
      writeNonce(nonceView, counter)
      const ciphertext = backend.encrypt(key, nonce, plaintext, associatedData)
      counter += 1
      return ciphertext
    },
    decrypt(ciphertext: Uint8Array, associatedData?: Uint8Array) {
      writeNonce(nonceView, counter)
      const plaintext = backend.decrypt(key, nonce, ciphertext, associatedData)
      counter += 1
      return plaintext
    },
  }
}

const channel = (sending: CipherState, receiving: CipherState, handshakeHash: Uint8Array): Channel => {
  let failed = false
  return {
    handshakeHash,
    encrypt(plaintext) {
      if (failed) throw new Error("Noise: the channel failed to decrypt a frame and is closed")
      try {
        return sending.encrypt(plaintext)
      } catch (error) {
        failed = true
        throw error
      }
    },
    decrypt(ciphertext) {
      if (failed) throw new Error("Noise: the channel failed to decrypt a frame and is closed")
      try {
        return receiving.decrypt(ciphertext)
      } catch (error) {
        failed = true
        throw error
      }
    },
  }
}

const symmetricState = (prologue: Uint8Array, backend: NoiseBackend) => {
  let chainingKey: Uint8Array = PROTOCOL_NAME
  let hash: Uint8Array = PROTOCOL_NAME
  let cipher: CipherState | undefined
  const keyed = () => {
    if (!cipher) throw new Error("Noise: no key mixed in yet")
    return cipher
  }
  const mixHash = (data: Uint8Array) => {
    hash = sha256(concatBytes(hash, data))
  }
  const deriveKeys = (inputKeyMaterial: Uint8Array) => {
    const output = hkdf(sha256, inputKeyMaterial, chainingKey, undefined, 2 * KEY_BYTES)
    return [output.subarray(0, KEY_BYTES), output.subarray(KEY_BYTES)] as const
  }
  mixHash(prologue)
  return {
    mixHash,
    mixKey(inputKeyMaterial: Uint8Array) {
      const [nextChainingKey, key] = deriveKeys(inputKeyMaterial)
      chainingKey = nextChainingKey
      cipher = cipherState(key, backend)
    },
    encryptAndHash(plaintext: Uint8Array) {
      const ciphertext = keyed().encrypt(plaintext, hash)
      mixHash(ciphertext)
      return ciphertext
    },
    decryptAndHash(ciphertext: Uint8Array) {
      const plaintext = keyed().decrypt(ciphertext, hash)
      mixHash(ciphertext)
      return plaintext
    },
    split(role: "initiator" | "responder") {
      const [initiatorKey, responderKey] = deriveKeys(new Uint8Array(0))
      const initiatorToResponder = cipherState(initiatorKey, backend)
      const responderToInitiator = cipherState(responderKey, backend)
      return role === "initiator"
        ? channel(initiatorToResponder, responderToInitiator, hash)
        : channel(responderToInitiator, initiatorToResponder, hash)
    },
  }
}

const handshakeMessage = (message: Uint8Array, minimumBytes = 0) => {
  if (message.length < minimumBytes || message.length > MAX_HANDSHAKE_MESSAGE_BYTES) {
    throw new Error(`Noise: a handshake message must be ${minimumBytes} to ${MAX_HANDSHAKE_MESSAGE_BYTES} bytes`)
  }
  return message
}

const once = <A, B>(step: (input: A) => B) => {
  let ran = false
  return (input: A) => {
    if (ran) throw new Error("Noise: a handshake step runs once")
    ran = true
    return step(input)
  }
}

export const createNoise = (backend: NoiseBackend) => {
  const dh = (local: KeyPair, remotePublicKey: Uint8Array) => backend.dh(local.secretKey, remotePublicKey)

  const keyPairFromSecret = (secretKey: Uint8Array): KeyPair => ({
    publicKey: backend.publicKeyFromSecret(secretKey),
    secretKey,
  })

  const generateKeyPair = (): KeyPair => backend.generateKeyPair()

  const initiate = (input: {
    readonly prologue: Uint8Array
    readonly local: KeyPair
    readonly remoteStatic: Uint8Array
    readonly payload: Uint8Array
    readonly ephemeral?: KeyPair
  }) => {
    const { local, remoteStatic } = input
    if (remoteStatic.length !== KEY_BYTES) throw new Error(`Noise: the remote static key must be ${KEY_BYTES} bytes`)
    const ephemeral = input.ephemeral ?? generateKeyPair()
    const state = symmetricState(input.prologue, backend)
    state.mixHash(remoteStatic)

    state.mixHash(ephemeral.publicKey)
    state.mixKey(dh(ephemeral, remoteStatic))
    const encryptedStatic = state.encryptAndHash(local.publicKey)
    state.mixKey(dh(local, remoteStatic))
    const message = handshakeMessage(
      concatBytes(ephemeral.publicKey, encryptedStatic, state.encryptAndHash(input.payload)),
    )

    return {
      message,
      finish: once((reply: Uint8Array) => {
        handshakeMessage(reply, KEY_BYTES + TAG_BYTES)
        const remoteEphemeral = reply.slice(0, KEY_BYTES)
        state.mixHash(remoteEphemeral)
        state.mixKey(dh(ephemeral, remoteEphemeral))
        state.mixKey(dh(local, remoteEphemeral))
        const payload = state.decryptAndHash(reply.subarray(KEY_BYTES))
        return { payload, channel: state.split("initiator") }
      }),
    }
  }

  const respond = (input: {
    readonly prologue: Uint8Array
    readonly local: KeyPair
    readonly message: Uint8Array
    readonly ephemeral?: KeyPair
  }) => {
    const { local } = input
    const message = handshakeMessage(input.message, 2 * KEY_BYTES + 2 * TAG_BYTES)
    const state = symmetricState(input.prologue, backend)
    state.mixHash(local.publicKey)

    const remoteEphemeral = message.slice(0, KEY_BYTES)
    state.mixHash(remoteEphemeral)
    state.mixKey(dh(local, remoteEphemeral))
    const remoteStatic = state.decryptAndHash(message.subarray(KEY_BYTES, 2 * KEY_BYTES + TAG_BYTES))
    state.mixKey(dh(local, remoteStatic))
    const payload = state.decryptAndHash(message.subarray(2 * KEY_BYTES + TAG_BYTES))

    return {
      remoteStatic,
      payload,
      reply: once((replyPayload: Uint8Array) => {
        const ephemeral = input.ephemeral ?? generateKeyPair()
        state.mixHash(ephemeral.publicKey)
        state.mixKey(dh(ephemeral, remoteEphemeral))
        state.mixKey(dh(ephemeral, remoteStatic))
        const reply = handshakeMessage(concatBytes(ephemeral.publicKey, state.encryptAndHash(replyPayload)))
        return { message: reply, channel: state.split("responder") }
      }),
    }
  }

  return { keyPairFromSecret, generateKeyPair, initiate, respond }
}

const defaultNoise = createNoise(defaultBackend)
export const { keyPairFromSecret, generateKeyPair, initiate, respond } = defaultNoise

export const newNonce = () => randomBytes(32)

export const commitment = (nonce: Uint8Array) => sha256(nonce)

export const approvalCode = (handshakeHash: Uint8Array, clientNonce: Uint8Array, serverNonce: Uint8Array) => {
  const digest = sha256(concatBytes(handshakeHash, clientNonce, serverNonce))
  const value = Math.floor(digest.subarray(0, 4).reduce((total, byte) => total * 256 + byte, 0) / 4)
  const characters = Array.from({ length: 6 }, (_, index) =>
    APPROVAL_ALPHABET.charAt(Math.floor(value / 32 ** (5 - index)) % 32),
  ).join("")
  return `${characters.slice(0, 3)}-${characters.slice(3)}`
}

export const encodeKey = (key: Uint8Array) => Base64Url.encode(key)

export const decodeKey = (text: string): Uint8Array | null => {
  const key = Result.getOrNull(Base64Url.decode(text))
  return key?.length === KEY_BYTES && encodeKey(key) === text ? key : null
}
