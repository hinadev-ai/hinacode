import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js"
import { type Channel, generateKeyPair, initiate, REMOTE_PROLOGUE, respond } from "./noise.ts"

export type PeerRequest =
  | { readonly type: "respond"; readonly message: string }
  | { readonly type: "initiate"; readonly hostKey: string }
  | { readonly type: "finish"; readonly message: string }
  | { readonly type: "echo"; readonly message: string }

const local = generateKeyPair()
let initiator: ReturnType<typeof initiate> | undefined
let channel: Channel | undefined

const answer = (request: PeerRequest): string => {
  switch (request.type) {
    case "respond": {
      const responder = respond({ prologue: REMOTE_PROLOGUE, local, message: hexToBytes(request.message) })
      const reply = responder.reply(utf8ToBytes("ready"))
      channel = reply.channel
      return bytesToHex(reply.message)
    }
    case "initiate": {
      initiator = initiate({
        prologue: REMOTE_PROLOGUE,
        local,
        remoteStatic: hexToBytes(request.hostKey),
        payload: utf8ToBytes("hello"),
      })
      return bytesToHex(initiator.message)
    }
    case "finish": {
      if (!initiator) throw new Error("The peer has not initiated a handshake")
      const finished = initiator.finish(hexToBytes(request.message))
      channel = finished.channel
      return bytesToHex(finished.payload)
    }
    case "echo": {
      if (!channel) throw new Error("The peer has no channel")
      return bytesToHex(channel.encrypt(channel.decrypt(hexToBytes(request.message))))
    }
  }
}

process.on("message", (request: PeerRequest) => process.send?.(answer(request)))
process.send?.({ runtime: process.versions["electron"] ? "electron" : "node", publicKey: bytesToHex(local.publicKey) })
