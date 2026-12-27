import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { VM_AUDIO_CHANNELS, VM_AUDIO_FRAME_MS, VM_AUDIO_PORT, VM_AUDIO_RATE, vmAudioBootstrapScript } from "./audio.ts"

const SERVER_PAYLOAD = /printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d > "\$tmp_srv"/

const extractServerSource = (script: string) => {
  const encoded = SERVER_PAYLOAD.exec(script)?.[1]
  expect(encoded).toBeDefined()
  return Buffer.from(encoded!, "base64").toString("utf8")
}

test("guest audio bootstrap embeds a syntactically valid Python server on the configured port and format", () => {
  const script = vmAudioBootstrapScript()
  expect(script).toContain("chmod 600 /tmp/.hinacode-audio.token")
  expect(script).toContain(`rate=${VM_AUDIO_RATE} channels=${VM_AUDIO_CHANNELS}`)

  const source = extractServerSource(script)
  expect(source).toContain(`PORT = ${VM_AUDIO_PORT}`)
  expect(source).toContain(`RATE = ${VM_AUDIO_RATE}`)
  expect(source).toContain(`CHANNELS = ${VM_AUDIO_CHANNELS}`)
  expect(source).toContain(`FRAME_MS = ${VM_AUDIO_FRAME_MS}`)

  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-py-"))
  try {
    const file = join(dir, "server.py")
    writeFileSync(file, source, "utf8")
    execFileSync("python3", ["-m", "py_compile", file], { stdio: "pipe" })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("guest OggOpusDemuxer skips OpusHead/OpusTags and reassembles multi-segment packets", () => {
  const source = extractServerSource(vmAudioBootstrapScript())
  const dir = mkdtempSync(join(tmpdir(), "hinacode-ogg-py-"))
  try {
    writeFileSync(join(dir, "server.py"), source, "utf8")
    const out = execFileSync(
      "python3",
      [
        "-c",
        `import sys, struct, json
sys.path.insert(0, ${JSON.stringify(dir)})
from server import OggOpusDemuxer

def make_page(segments):
    body = b"".join(segments)
    header = b"OggS" + struct.pack("<BBQIIIB", 0, 0, 0, 1, 0, 0, len(segments)) + bytes(len(s) for s in segments)
    return header + body

p1 = make_page([b"OpusHead" + b"\\x01\\x02"])
p2 = make_page([b"OpusTags" + b"test"])
pkt_exact_255 = bytes([0xAA] * 255)
p3 = make_page([b"\\x01\\x02\\x03", pkt_exact_255, b"", bytes([0xBB] * 255)])
p4 = make_page([b"\\xCC\\xDD"])

demux = OggOpusDemuxer()
stream = p1 + p2 + p3 + p4
got = []
for i in range(0, len(stream), 13):
    got.extend(demux.feed(stream[i:i+13]))
print(json.dumps([list(g[:3]) + [len(g)] for g in got]))`,
      ],
      { encoding: "utf8" },
    )
    expect(JSON.parse(out)).toEqual([
      [1, 2, 3, 3],
      [0xaa, 0xaa, 0xaa, 255],
      [0xbb, 0xbb, 0xbb, 257],
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("guest audio server rejects unauthorized, wrong-path, and malformed requests without leaking sockets", () => {
  const source = extractServerSource(vmAudioBootstrapScript())
  const dir = mkdtempSync(join(tmpdir(), "hinacode-srv-py-"))
  try {
    writeFileSync(join(dir, "server.py"), source, "utf8")
    const out = execFileSync(
      "python3",
      [
        "-c",
        `import json, socket, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import server

token = "a" * 64

def exchange(raw_req):
    a, b = socket.socketpair()
    assert server.connection_slots.acquire(blocking=False)
    a.sendall(raw_req)
    server.handle_client(b, token)
    resp = a.recv(4096).decode("latin1")
    a.close()
    return resp.splitlines()[0] if resp else ""

results = [
    exchange(b"GET /wrong HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n"),
    exchange(b"GET /audio HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer bad\\r\\n\\r\\n"),
    exchange(b"GET /audio HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer " + token.encode() + b"\\r\\n\\r\\n"),
    exchange(b"GET http://[/audio HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n"),
    exchange(b"GET /audio HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer " + token.encode() + b"\\r\\nSec-WebSocket-Key: \\xff\\r\\n\\r\\n"),
]
print(json.dumps(results))`,
      ],
      { encoding: "utf8" },
    )
    expect(JSON.parse(out)).toEqual([
      "HTTP/1.1 404 Not Found",
      "HTTP/1.1 401 Unauthorized",
      "HTTP/1.1 400 Bad Request",
      "HTTP/1.1 400 Bad Request",
      "HTTP/1.1 400 Bad Request",
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
