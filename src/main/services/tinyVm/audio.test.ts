import { execFileSync, spawn, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { VM_AUDIO_CHANNELS, VM_AUDIO_FRAME_MS, VM_AUDIO_PORT, VM_AUDIO_RATE, vmAudioBootstrapScript } from "./audio.ts"

const SERVER_PAYLOAD = /SCRIPT_B64 = "([A-Za-z0-9+/=]+)"/

const extractServerSource = (script: string) => {
  const encoded = SERVER_PAYLOAD.exec(script)?.[1]
  expect(encoded).toBeDefined()
  return Buffer.from(encoded!, "base64").toString("utf8")
}

test("guest audio bootstrap embeds a syntactically valid Python server on the configured port and format", () => {
  const script = vmAudioBootstrapScript()
  expect(script).toContain("chmod 600 '/tmp/.hinacode-audio.token'")
  expect(script).toContain(`rate=${VM_AUDIO_RATE} channels=${VM_AUDIO_CHANNELS}`)

  const source = extractServerSource(script)
  expect(source).toContain(`PORT = ${VM_AUDIO_PORT}`)
  expect(source).toContain(`RATE = ${VM_AUDIO_RATE}`)
  expect(source).toContain(`CHANNELS = ${VM_AUDIO_CHANNELS}`)
  expect(source).toContain(`FRAME_MS = ${VM_AUDIO_FRAME_MS}`)
  expect(source).toContain("except socket.timeout:")
  expect(source).not.toContain("except TimeoutError:")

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
    a.sendall(raw_req)
    server.handle_client(b, token)
    resp = a.recv(4096).decode("latin1")
    a.close()
    return resp.splitlines()[0] if resp else ""

results = [
    exchange(b"GET /wrong HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n"),
    exchange(b"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n"),
    exchange(b"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer " + token.encode() + b"\\r\\n\\r\\n"),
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
      "HTTP/1.1 200 OK",
      "HTTP/1.1 401 Unauthorized",
      "HTTP/1.1 400 Bad Request",
      "HTTP/1.1 400 Bad Request",
      "HTTP/1.1 400 Bad Request",
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const writeExecutable = (dir: string, name: string, body: string) => {
  const path = join(dir, name)
  writeFileSync(path, body, "utf8")
  chmodSync(path, 0o755)
  return path
}

const makeFakeBin = (dir: string, options: { readonly pactlAlwaysOk: boolean }) => {
  const binDir = join(dir, "bin")
  mkdirSync(binDir, { recursive: true })
  const pulseStarted = join(dir, "pulse-started")
  writeExecutable(
    binDir,
    "pactl",
    options.pactlAlwaysOk
      ? `#!/bin/sh
if [ "$1" = "get-default-sink" ]; then echo "hinacode_out"; exit 0; fi
exit 0
`
      : `#!/bin/sh
if [ -f "${pulseStarted}" ]; then
  if [ "$1" = "get-default-sink" ]; then echo "hinacode_out"; exit 0; fi
  exit 0
fi
exit 1
`,
  )
  writeExecutable(
    binDir,
    "pulseaudio",
    `#!/bin/sh
touch "${pulseStarted}"
exit 0
`,
  )
  writeExecutable(binDir, "parec", "#!/bin/sh\nexit 0\n")
  writeExecutable(binDir, "ffmpeg", "#!/bin/sh\nexit 0\n")
  return binDir
}

const reserveFreePort = async (): Promise<number> => {
  const srv = createServer()
  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => resolve())
  })
  const address = srv.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

const stopManagedServer = (stateDir: string) => {
  try {
    const meta = JSON.parse(readFileSync(join(stateDir, ".hinacode-audio.meta"), "utf8")) as {
      readonly pid?: number
    }
    if (typeof meta.pid === "number" && meta.pid > 1) {
      const cmdline = readFileSync(`/proc/${meta.pid}/cmdline`, "utf8")
      if (cmdline.includes(".hinacode-audio-server.py")) process.kill(meta.pid, "SIGTERM")
    }
  } catch {}
}

const procStartTime = (pid: number) => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]
}

const procState = (pid: number) => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0]
}

test("bootstrap refuses to succeed when an unrelated service occupies the audio port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-port-"))
  const binDir = makeFakeBin(dir, { pactlAlwaysOk: true })
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const squatter = createServer((socket) => {
    socket.end("unrelated service\n")
  })
  await new Promise<void>((resolve, reject) => {
    squatter.once("error", reject)
    squatter.listen(0, "127.0.0.1", () => resolve())
  })
  const address = squatter.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  try {
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"a".repeat(64)}\n`, { mode: 0o600 })
    const script = vmAudioBootstrapScript({
      port,
      stateDir: dir,
      pulseSocketPath: join(dir, "pulse.sock"),
    })
    const result = spawnSync("bash", ["-c", script], {
      env: { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(`Port ${port} is already in use`)
  } finally {
    await new Promise<void>((resolve) => squatter.close(() => resolve()))
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bootstrap does not overwrite an existing user PulseAudio client.conf and starts PulseAudio on the default socket", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-pulse-"))
  const binDir = join(dir, "bin")
  mkdirSync(binDir, { recursive: true })
  const pulseArgsLog = join(dir, "pulseaudio.args")
  const pulseEnvLog = join(dir, "pulseaudio.env")
  const defaultSockFlag = join(dir, "default-socket-ready")
  const privateSockFlag = join(dir, "private-socket-ready")
  writeExecutable(
    binDir,
    "pulseaudio",
    `#!/bin/sh
printf '%s\\n' "$@" > "${pulseArgsLog}"
printf 'XDG_RUNTIME_DIR=%s\\n' "\${XDG_RUNTIME_DIR:-}" > "${pulseEnvLog}"
for arg in "$@"; do
  case "$arg" in
    --load=module-native-protocol-unix) touch "${defaultSockFlag}" ;;
    --load=module-native-protocol-unix\\ socket=*) touch "${privateSockFlag}" ;;
  esac
done
exit 0
`,
  )
  writeExecutable(
    binDir,
    "pactl",
    `#!/bin/sh
if [ -n "\${PULSE_SERVER:-}" ]; then
  [ -f "${privateSockFlag}" ] || exit 1
else
  [ -f "${defaultSockFlag}" ] || exit 1
fi
if [ "$1" = "get-default-sink" ]; then echo "hinacode_out"; exit 0; fi
exit 0
`,
  )
  writeExecutable(binDir, "parec", "#!/bin/sh\nexit 0\n")
  writeExecutable(binDir, "ffmpeg", "#!/bin/sh\nexit 0\n")
  const homeDir = join(dir, "home")
  const pulseDir = join(homeDir, ".config", "pulse")
  mkdirSync(pulseDir, { recursive: true })
  const clientConf = join(pulseDir, "client.conf")
  const original = "# user custom PulseAudio config\ndefault-server = unix:/tmp/user-custom-pulse.sock\n"
  writeFileSync(clientConf, original, "utf8")
  const port = await reserveFreePort()
  try {
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"b".repeat(64)}\n`, { mode: 0o600 })
    const script = vmAudioBootstrapScript({
      port,
      stateDir: dir,
      pulseSocketPath: join(dir, "pulse.sock"),
    })
    const result = spawnSync("bash", ["-c", script], {
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, HOME: homeDir },
      encoding: "utf8",
    })
    expect(result.status).toBe(0)
    expect(readFileSync(clientConf, "utf8")).toBe(original)
    const args = readFileSync(pulseArgsLog, "utf8")
    expect(args).toContain("--load=module-native-protocol-unix")
    expect(args).toContain(`--load=module-native-protocol-unix socket=${join(dir, "pulse.sock")}`)
    const pulseEnv = readFileSync(pulseEnvLog, "utf8")
    expect(pulseEnv).not.toContain("hinacode-pulse-runtime")
    const plainAppProbe = spawnSync("pactl", ["info"], {
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, HOME: homeDir },
      encoding: "utf8",
    })
    expect(plainAppProbe.status).toBe(0)
  } finally {
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bootstrap does not kill an unrelated live process referenced by a stale PID or metadata file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-pid-"))
  const binDir = makeFakeBin(dir, { pactlAlwaysOk: true })
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const bystander = spawn("sleep", ["60"], { stdio: "ignore" })
  const port = await reserveFreePort()
  try {
    expect(bystander.pid).toBeDefined()
    const pid = bystander.pid!
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"c".repeat(64)}\n`, { mode: 0o600 })
    writeFileSync(join(dir, ".hinacode-audio.pid"), `${pid}\n`, "utf8")
    writeFileSync(
      join(dir, ".hinacode-audio.meta"),
      JSON.stringify({ pid, start: procStartTime(pid), scriptHash: "stale" }),
      "utf8",
    )
    const script = vmAudioBootstrapScript({
      port,
      stateDir: dir,
      pulseSocketPath: join(dir, "pulse.sock"),
    })
    const result = spawnSync("bash", ["-c", script], {
      env: { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    })
    expect(result.status).toBe(0)
    expect(procState(pid)).not.toBe("Z")
    expect(bystander.exitCode).toBeNull()
    expect(bystander.signalCode).toBeNull()
  } finally {
    try {
      if (bystander.pid !== undefined) process.kill(bystander.pid, "SIGKILL")
    } catch {}
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bootstrap does not kill a process with a matching command line when its start time differs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-starttime-"))
  const binDir = makeFakeBin(dir, { pactlAlwaysOk: true })
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const serverPath = join(dir, ".hinacode-audio-server.py")
  const decoy = spawn("python3", ["-c", "import time; time.sleep(60)", serverPath], { stdio: "ignore" })
  const port = await reserveFreePort()
  try {
    expect(decoy.pid).toBeDefined()
    const pid = decoy.pid!
    const actualStart = procStartTime(pid)
    const wrongStart = actualStart === "1" ? "2" : "1"
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"f".repeat(64)}\n`, { mode: 0o600 })
    writeFileSync(
      join(dir, ".hinacode-audio.meta"),
      JSON.stringify({ pid, start: wrongStart, scriptHash: "stale" }),
      "utf8",
    )
    const script = vmAudioBootstrapScript({
      port,
      stateDir: dir,
      pulseSocketPath: join(dir, "pulse.sock"),
    })
    const result = spawnSync("bash", ["-c", script], {
      env: { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    })
    expect(result.status).toBe(0)
    expect(procState(pid)).not.toBe("Z")
    expect(decoy.exitCode).toBeNull()
    expect(decoy.signalCode).toBeNull()
  } finally {
    try {
      if (decoy.pid !== undefined) process.kill(decoy.pid, "SIGKILL")
    } catch {}
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bootstrap rejects readiness when another listener takes the port after the pre-start check", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-race-"))
  const binDir = makeFakeBin(dir, { pactlAlwaysOk: true })
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const port = await reserveFreePort()
  const realPython = execFileSync("which", ["python3"], { encoding: "utf8" }).trim()
  const roguePidFile = join(dir, "rogue.pid")
  const serverPath = join(dir, ".hinacode-audio-server.py")
  writeExecutable(
    binDir,
    "python3",
    `#!/bin/sh
if [ "$1" = "${serverPath}" ]; then
  "${realPython}" -c 'import os, socket, time
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", ${port}))
s.listen(4)
open(${JSON.stringify(roguePidFile)}, "w").write(str(os.getpid()))
time.sleep(10)
' >/dev/null 2>&1 </dev/null &
  for _ in $(seq 30); do [ -f "${roguePidFile}" ] && break; sleep 0.02; done
  exec "${realPython}" -c 'import time; time.sleep(0.6)' "$1"
fi
exec "${realPython}" "$@"
`,
  )
  try {
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"1".repeat(64)}\n`, { mode: 0o600 })
    const script = vmAudioBootstrapScript({
      port,
      stateDir: dir,
      pulseSocketPath: join(dir, "pulse.sock"),
    })
    const result = spawnSync("bash", ["-c", script], {
      env: { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(`failed to own and verify port ${port}`)
  } finally {
    try {
      const roguePid = Number(readFileSync(roguePidFile, "utf8").trim())
      if (Number.isInteger(roguePid) && roguePid > 1) process.kill(roguePid, "SIGKILL")
    } catch {}
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("slow unauthenticated clients cannot exhaust stream slots and expire on a single header deadline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-slots-"))
  const source = extractServerSource(vmAudioBootstrapScript({ stateDir: dir }))
  const port = await reserveFreePort()
  try {
    const token = "9".repeat(64)
    writeFileSync(join(dir, ".hinacode-audio.token"), `${token}\n`, { mode: 0o600 })
    writeFileSync(join(dir, "server.py"), source, "utf8")
    const out = execFileSync(
      "python3",
      [
        "-c",
        `import json, socket, subprocess, sys, threading, time
sys.path.insert(0, ${JSON.stringify(dir)})
import server

server.PORT = ${port}
server.HANDSHAKE_TIMEOUT_SECONDS = 0.4
server.MAX_PENDING_HANDSHAKES = 10
server.handshake_slots = threading.BoundedSemaphore(server.MAX_PENDING_HANDSHAKES)
server.signal.signal = lambda *_: None
server.start_capture = lambda enc, mon: (
    subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"], stdout=subprocess.PIPE),
    None,
)
t = threading.Thread(target=server.main, daemon=True)
t.start()

for _ in range(40):
    try:
        with socket.create_connection(("127.0.0.1", ${port}), timeout=0.1):
            break
    except OSError:
        time.sleep(0.02)

slow = []
for _ in range(8):
    s = socket.create_connection(("127.0.0.1", ${port}), timeout=1.0)
    s.sendall(b"G")
    slow.append(s)

def send_req(raw):
    with socket.create_connection(("127.0.0.1", ${port}), timeout=1.0) as s:
        s.sendall(raw)
        data = s.recv(4096).decode("latin1")
        return data.splitlines()[0] if data else ""

health_status = send_req(
    f"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer ${token}\\r\\n\\r\\n".encode()
)

audio_status = send_req(
    f"GET /audio?encoding=pcm HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer ${token}\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n".encode()
)

extra_slow = []
for _ in range(2):
    s = socket.create_connection(("127.0.0.1", ${port}), timeout=1.0)
    s.sendall(b"G")
    extra_slow.append(s)

overflow_status = send_req(b"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n")

started = time.monotonic()
closed_by_deadline = False
while time.monotonic() - started < 1.5:
    try:
        slow[0].sendall(b"E")
        slow[0].settimeout(0.05)
        try:
            if slow[0].recv(16) == b"":
                closed_by_deadline = True
                break
        except socket.timeout:
            pass
    except OSError:
        closed_by_deadline = True
        break
    time.sleep(0.08)

for s in slow + extra_slow:
    try:
        s.close()
    except OSError:
        pass
server.shutdown_event.set()
t.join(timeout=2.0)
print(json.dumps({
    "health": health_status,
    "audio": audio_status,
    "overflow": overflow_status,
    "closedByDeadline": closed_by_deadline,
}))`,
      ],
      { encoding: "utf8" },
    )
    expect(JSON.parse(out)).toEqual({
      health: "HTTP/1.1 200 OK",
      audio: "HTTP/1.1 101 Switching Protocols",
      overflow: "HTTP/1.1 503 Service Unavailable",
      closedByDeadline: true,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bootstrap reuses an already-healthy managed audio server without restarting it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-reuse-"))
  const binDir = makeFakeBin(dir, { pactlAlwaysOk: true })
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const port = await reserveFreePort()
  const opts = {
    port,
    stateDir: dir,
    pulseSocketPath: join(dir, "pulse.sock"),
  }
  try {
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"d".repeat(64)}\n`, { mode: 0o600 })
    const first = spawnSync("bash", ["-c", vmAudioBootstrapScript(opts)], {
      env: { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    })
    expect(first.status).toBe(0)
    const firstMeta = JSON.parse(readFileSync(join(dir, ".hinacode-audio.meta"), "utf8")) as {
      readonly pid: number
      readonly start: string
    }

    writeFileSync(join(dir, ".hinacode-audio.token"), `${"e".repeat(64)}\n`, { mode: 0o600 })
    const second = spawnSync("bash", ["-c", vmAudioBootstrapScript(opts)], {
      env: { ...process.env, HOME: homeDir, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      encoding: "utf8",
    })
    expect(second.status).toBe(0)
    const secondMeta = JSON.parse(readFileSync(join(dir, ".hinacode-audio.meta"), "utf8")) as {
      readonly pid: number
      readonly start: string
    }
    expect(secondMeta.pid).toBe(firstMeta.pid)
    expect(secondMeta.start).toBe(firstMeta.start)
  } finally {
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bootstrap exports XDG_RUNTIME_DIR from /run/user/<uid> to attach to an existing session daemon", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-xdg-"))
  const binDir = join(dir, "bin")
  mkdirSync(binDir, { recursive: true })
  const runUserBase = join(dir, "run-user")
  const uid = process.getuid?.() ?? 0
  const sessionRuntimeDir = join(runUserBase, String(uid))
  mkdirSync(sessionRuntimeDir, { recursive: true })
  writeExecutable(
    binDir,
    "pactl",
    `#!/bin/sh
if [ "\${XDG_RUNTIME_DIR:-}" = "${sessionRuntimeDir}" ]; then
  if [ "$1" = "get-default-sink" ]; then echo "session_out"; exit 0; fi
  exit 0
fi
exit 1
`,
  )
  writeExecutable(binDir, "pulseaudio", "#!/bin/sh\necho 'should not start a second daemon' >&2\nexit 1\n")
  writeExecutable(binDir, "parec", "#!/bin/sh\nexit 0\n")
  writeExecutable(binDir, "ffmpeg", "#!/bin/sh\nexit 0\n")
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const port = await reserveFreePort()
  try {
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"2".repeat(64)}\n`, { mode: 0o600 })
    const script = vmAudioBootstrapScript({
      port,
      stateDir: dir,
      pulseSocketPath: join(dir, "pulse.sock"),
      runUserBase,
    })
    const result = spawnSync("bash", ["-c", script], {
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, HOME: homeDir },
      encoding: "utf8",
    })
    expect(result.status).toBe(0)
  } finally {
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("reused private daemon loads the session runtime socket once and fails if loading fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-reuse-xdg-"))
  const binDir = join(dir, "bin")
  mkdirSync(binDir, { recursive: true })
  const runUserBase = join(dir, "run-user")
  const uid = process.getuid?.() ?? 0
  const sessionRuntimeDir = join(runUserBase, String(uid))
  const pulseSock = join(dir, "pulse.sock")
  const modulesFile = join(dir, "modules.txt")
  const loadLog = join(dir, "loads.log")
  const failLoadFlag = join(dir, "fail-load")
  const realPython = execFileSync("which", ["python3"], { encoding: "utf8" }).trim()
  const sockHolderPidFile = join(dir, "sockholder.pid")

  writeExecutable(
    binDir,
    "pulseaudio",
    `#!/bin/sh
"${realPython}" -c 'import os, socket, time
p = ${JSON.stringify(pulseSock)}
try: os.unlink(p)
except OSError: pass
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.bind(p)
s.listen(1)
open(${JSON.stringify(sockHolderPidFile)}, "w").write(str(os.getpid()))
time.sleep(20)
' >/dev/null 2>&1 </dev/null &
for _ in $(seq 30); do [ -S "${pulseSock}" ] && break; sleep 0.02; done
touch "${modulesFile}"
exit 0
`,
  )
  writeExecutable(
    binDir,
    "pactl",
    `#!/bin/sh
if [ "$1" = "list" ] && [ "$2" = "short" ] && [ "$3" = "modules" ]; then
  cat "${modulesFile}" 2>/dev/null || true
  exit 0
fi
if [ "$1" = "load-module" ] && [ "$2" = "module-native-protocol-unix" ]; then
  [ -f "${failLoadFlag}" ] && exit 1
  sock="\${3#socket=}"
  echo "$3" >> "${loadLog}"
  echo "99 module-native-protocol-unix $3" >> "${modulesFile}"
  "${realPython}" -c 'import os, socket, sys
p = sys.argv[1]
try: os.unlink(p)
except OSError: pass
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.bind(p)
s.listen(1)
' "$sock"
  exit 0
fi
if [ -n "\${PULSE_SERVER:-}" ]; then
  [ -S "${pulseSock}" ] || exit 1
elif [ -n "\${XDG_RUNTIME_DIR:-}" ]; then
  [ -S "\${XDG_RUNTIME_DIR}/pulse/native" ] || exit 1
else
  [ -S "${pulseSock}" ] || exit 1
fi
if [ "$1" = "get-default-sink" ]; then echo "hinacode_out"; exit 0; fi
exit 0
`,
  )
  writeExecutable(binDir, "parec", "#!/bin/sh\nexit 0\n")
  writeExecutable(binDir, "ffmpeg", "#!/bin/sh\nexit 0\n")
  const homeDir = join(dir, "home")
  mkdirSync(homeDir, { recursive: true })
  const port = await reserveFreePort()
  const opts = { port, stateDir: dir, pulseSocketPath: pulseSock, runUserBase }
  const runBootstrap = () =>
    spawnSync("bash", ["-c", vmAudioBootstrapScript(opts)], {
      env: { PATH: `${binDir}:${process.env.PATH ?? ""}`, HOME: homeDir },
      encoding: "utf8",
    })
  try {
    writeFileSync(join(dir, ".hinacode-audio.token"), `${"3".repeat(64)}\n`, { mode: 0o600 })
    expect(runBootstrap().status).toBe(0)

    mkdirSync(sessionRuntimeDir, { recursive: true })
    writeFileSync(failLoadFlag, "1")
    expect(runBootstrap().status).not.toBe(0)
    rmSync(failLoadFlag)

    expect(runBootstrap().status).toBe(0)
    expect(runBootstrap().status).toBe(0)
    const loads = readFileSync(loadLog, "utf8").trim().split("\n").filter(Boolean)
    expect(loads).toEqual([`socket=${sessionRuntimeDir}/pulse/native`])
  } finally {
    try {
      const holderPid = Number(readFileSync(sockHolderPidFile, "utf8").trim())
      if (Number.isInteger(holderPid) && holderPid > 1) process.kill(holderPid, "SIGKILL")
    } catch {}
    stopManagedServer(dir)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("guest audio server survives a RuntimeError when spawning a client thread without leaking slots", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hinacode-audio-thread-err-"))
  const source = extractServerSource(vmAudioBootstrapScript({ stateDir: dir }))
  const port = await reserveFreePort()
  try {
    const token = "4".repeat(64)
    writeFileSync(join(dir, ".hinacode-audio.token"), `${token}\n`, { mode: 0o600 })
    writeFileSync(join(dir, "server.py"), source, "utf8")
    const out = execFileSync(
      "python3",
      [
        "-c",
        `import json, socket, sys, threading, time
sys.path.insert(0, ${JSON.stringify(dir)})
import server

server.PORT = ${port}
server.MAX_PENDING_HANDSHAKES = 1
server.handshake_slots = threading.BoundedSemaphore(1)
server.signal.signal = lambda *_: None

real_start = threading.Thread.start
failed_once = {"done": False}
def flaky_start(self):
    if self._target is server.handle_client and not failed_once["done"]:
        failed_once["done"] = True
        raise RuntimeError("can't start new thread")
    return real_start(self)

threading.Thread.start = flaky_start
t = threading.Thread(target=server.main, daemon=True)
t.start()

for _ in range(40):
    try:
        with socket.create_connection(("127.0.0.1", ${port}), timeout=0.1) as s:
            s.sendall(b"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\n\\r\\n")
            first = s.recv(4096).decode("latin1").splitlines()[0]
            break
    except OSError:
        time.sleep(0.02)

with socket.create_connection(("127.0.0.1", ${port}), timeout=1.0) as s:
    s.sendall(f"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nAuthorization: Bearer ${token}\\r\\n\\r\\n".encode())
    second = s.recv(4096).decode("latin1").splitlines()[0]

server.shutdown_event.set()
t.join(timeout=2.0)
print(json.dumps({"first": first, "second": second}))`,
      ],
      { encoding: "utf8" },
    )
    expect(JSON.parse(out)).toEqual({
      first: "HTTP/1.1 503 Service Unavailable",
      second: "HTTP/1.1 200 OK",
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
