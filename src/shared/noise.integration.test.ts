import { fork } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { expect, onTestFinished, test } from "vitest"
import { type Channel, generateKeyPair, initiate, REMOTE_PROLOGUE, respond } from "./noise.ts"
import type { PeerRequest } from "./noisePeer.fixture.ts"

const inElectron = process.versions["electron"] !== undefined
const otherRuntime = inElectron ? "node" : "electron"
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const startPeer = async () => {
  const child = fork(fileURLToPath(new URL("./noisePeer.fixture.ts", import.meta.url)), [], {
    execPath: inElectron ? "node" : (createRequire(import.meta.url)("electron") as string),
    execArgv: [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  })
  onTestFinished(() => void child.kill())
  let stderr = ""
  child.stderr?.on("data", (chunk) => (stderr += String(chunk)))
  const next = () =>
    new Promise<unknown>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", () => reject(new Error(`The ${otherRuntime} peer stopped: ${stderr}`)))
      child.once("message", resolve)
    })
  const { runtime, publicKey } = (await next()) as { readonly runtime: string; readonly publicKey: string }
  expect(runtime).toBe(otherRuntime)
  return {
    publicKey: hexToBytes(publicKey),
    ask: async (request: PeerRequest) => {
      const answered = next()
      child.send(request)
      return hexToBytes((await answered) as string)
    },
  }
}

type Peer = Awaited<ReturnType<typeof startPeer>>

const expectEcho = async (peer: Peer, channel: Channel) => {
  for (const text of ["first call", "second call"]) {
    const echoed = await peer.ask({ type: "echo", message: bytesToHex(channel.encrypt(utf8ToBytes(text))) })
    expect(textOf(channel.decrypt(echoed))).toBe(text)
  }
}

test(`initiates an encrypted link to ${otherRuntime}`, async () => {
  const peer = await startPeer()
  const initiator = initiate({
    prologue: REMOTE_PROLOGUE,
    local: generateKeyPair(),
    remoteStatic: peer.publicKey,
    payload: utf8ToBytes("hello"),
  })
  const finished = initiator.finish(await peer.ask({ type: "respond", message: bytesToHex(initiator.message) }))
  expect(textOf(finished.payload)).toBe("ready")
  await expectEcho(peer, finished.channel)
})

test(`answers an encrypted link from ${otherRuntime}`, async () => {
  const peer = await startPeer()
  const host = generateKeyPair()
  const message = await peer.ask({ type: "initiate", hostKey: bytesToHex(host.publicKey) })
  const responder = respond({ prologue: REMOTE_PROLOGUE, local: host, message })
  expect(responder.remoteStatic).toEqual(peer.publicKey)
  expect(textOf(responder.payload)).toBe("hello")
  const reply = responder.reply(utf8ToBytes("ready"))
  expect(textOf(await peer.ask({ type: "finish", message: bytesToHex(reply.message) }))).toBe("ready")
  await expectEcho(peer, reply.channel)
})
