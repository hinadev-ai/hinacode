import { createHash, randomBytes } from "node:crypto"
import { Effect, Schema } from "effect"
import { type RawData, WebSocket } from "ws"
import { VmAudioEncoding } from "../../../shared/domain.ts"
import { type BoatClient, xdgRuntimeDirPreamble } from "../boat/Boat.ts"
import type { SandboxGoneError, SbxClient, SbxError } from "./sbx.ts"
import { encodeTar } from "./tar.ts"

export const VM_AUDIO_PORT = 5901
export const VM_AUDIO_RATE = 48_000
export const VM_AUDIO_CHANNELS = 2
export const VM_AUDIO_FRAME_MS = 20
export const VM_AUDIO_FRAME_BYTES = (VM_AUDIO_RATE / (1000 / VM_AUDIO_FRAME_MS)) * VM_AUDIO_CHANNELS * 2
const AUDIO_SETUP_TIMEOUT_SECONDS = 180
const AUDIO_HANDSHAKE_TIMEOUT_MS = 10_000
const AUDIO_WS_MAX_PAYLOAD_BYTES = 256 * 1024
const BOAT_CONNECT_BACKOFF_MS = [300, 700, 1500] as const
const SETUP_OUTPUT_TAIL = 1000

const TOKEN_FILE = ".hinacode-audio.token"
const DEFAULT_STATE_DIR = "/tmp"
const PULSE_SOCKET_PATH = "/tmp/hinacode-pulse.sock"
const SINK_NAME = "hinacode_out"

export interface VmAudioBootstrapOptions {
  readonly port?: number
  readonly stateDir?: string
  readonly pulseSocketPath?: string
  readonly runUserBase?: string
}

const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`

const AudioFormatFrame = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("format"),
    encoding: VmAudioEncoding,
    sampleRate: Schema.Int.check(Schema.isBetween({ minimum: 8_000, maximum: 192_000 })),
    channels: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })),
    frameMs: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1000 })),
  }),
)

const decodeFormatFrame = Schema.decodeUnknownOption(AudioFormatFrame)

export interface VmAudioLink {
  readonly encoding: VmAudioEncoding
  readonly rate: number
  readonly channels: number
  readonly frameMs: number
  readonly ended: Promise<string>
  readonly close: () => void
}

export interface BoatAudioEndpoint {
  readonly token: string
  readonly hostUrl: string
}

const encodingQuery = (encoding: VmAudioEncoding): "opus" | "pcm" => (encoding === "opus" ? "opus" : "pcm")

const buildGuestAudioServerPy = (port: number, tokenPath: string) => String.raw`import base64
import hashlib
import hmac
import json
import os
import select
import shutil
import signal
import socket
import struct
import subprocess
import threading
import time
import urllib.parse

HOST = "127.0.0.1"
PORT = ${port}
RATE = ${VM_AUDIO_RATE}
CHANNELS = ${VM_AUDIO_CHANNELS}
FRAME_MS = ${VM_AUDIO_FRAME_MS}
FRAME_BYTES = ${VM_AUDIO_FRAME_BYTES}
SILENCE_TAIL_FRAMES = 10
TOKEN_PATH = ${JSON.stringify(tokenPath)}
SINK_NAME = "${SINK_NAME}"
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
KEEPALIVE_SECONDS = 10.0
HANDSHAKE_TIMEOUT_SECONDS = 5.0
MAX_HEADER_BYTES = 16384
MAX_CONNECTIONS = 8
MAX_PENDING_HANDSHAKES = 32

shutdown_event = threading.Event()
connection_slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
handshake_slots = threading.BoundedSemaphore(MAX_PENDING_HANDSHAKES)


def read_token():
    with open(TOKEN_PATH, "r", encoding="utf-8") as f:
        return f.read().strip()


def proc_start_time(pid):
    try:
        with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="replace") as f:
            data = f.read()
        rparen = data.rfind(")")
        if rparen < 0:
            return None
        fields = data[rparen + 2 :].split()
        return fields[19] if len(fields) > 19 and fields[0] != "Z" else None
    except OSError:
        return None


def resolve_monitor():
    try:
        out = subprocess.check_output(["pactl", "get-default-sink"], stderr=subprocess.DEVNULL, text=True).strip()
        if out and out != "n/a":
            return out + ".monitor"
    except Exception:
        pass
    try:
        info = subprocess.check_output(["pactl", "info"], stderr=subprocess.DEVNULL, text=True)
        for line in info.splitlines():
            if line.startswith("Default Sink:"):
                sink = line.split(":", 1)[1].strip()
                if sink and sink != "n/a":
                    return sink + ".monitor"
    except Exception:
        pass
    return SINK_NAME + ".monitor"


def ws_frame(opcode, payload=b""):
    length = len(payload)
    if length < 126:
        header = struct.pack("!BB", 0x80 | opcode, length)
    elif length < 65536:
        header = struct.pack("!BBH", 0x80 | opcode, 126, length)
    else:
        header = struct.pack("!BBQ", 0x80 | opcode, 127, length)
    return header + payload


def read_http_request(conn, timeout=None):
    buf = b""
    deadline = time.monotonic() + (HANDSHAKE_TIMEOUT_SECONDS if timeout is None else timeout)
    try:
        while b"\r\n\r\n" not in buf:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None, None
            conn.settimeout(remaining)
            chunk = conn.recv(4096)
            if not chunk:
                return None, None
            buf += chunk
            if len(buf) > MAX_HEADER_BYTES:
                return None, None
    except (socket.timeout, OSError):
        return None, None
    head = buf.split(b"\r\n\r\n", 1)[0].decode("latin1", errors="replace")
    lines = head.split("\r\n")
    if not lines:
        return None, None
    parts = lines[0].split(" ")
    target = parts[1] if len(parts) >= 2 else "/"
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    return target, headers


def stop_process(proc):
    if proc is None:
        return
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                pass
    for pipe in (proc.stdout, proc.stdin, proc.stderr):
        if pipe is not None:
            try:
                pipe.close()
            except OSError:
                pass


class OggOpusDemuxer:
    def __init__(self):
        self.buf = bytearray()
        self.pending = bytearray()

    def feed(self, data):
        self.buf.extend(data)
        packets = []
        while True:
            idx = self.buf.find(b"OggS")
            if idx < 0:
                if len(self.buf) > 3:
                    del self.buf[:-3]
                break
            if idx > 0:
                del self.buf[:idx]
            if len(self.buf) < 27:
                break
            seg_count = self.buf[26]
            header_end = 27 + seg_count
            if len(self.buf) < header_end:
                break
            lacing = self.buf[27:header_end]
            body_len = sum(lacing)
            page_end = header_end + body_len
            if len(self.buf) < page_end:
                break
            pos = header_end
            for seg_len in lacing:
                if seg_len > 0:
                    self.pending.extend(self.buf[pos : pos + seg_len])
                    pos += seg_len
                if seg_len < 255:
                    if self.pending:
                        pkt = bytes(self.pending)
                        self.pending.clear()
                        if not pkt.startswith(b"OpusHead") and not pkt.startswith(b"OpusTags"):
                            packets.append(pkt)
            del self.buf[:page_end]
        return packets


def recv_exact(conn, size, stop_event):
    buf = bytearray()
    while len(buf) < size and not stop_event.is_set() and not shutdown_event.is_set():
        try:
            r, _, _ = select.select([conn], [], [], 0.25)
        except (OSError, ValueError):
            return b""
        if not r:
            continue
        try:
            piece = conn.recv(size - len(buf))
        except OSError:
            return b""
        if not piece:
            return b""
        buf.extend(piece)
    return bytes(buf) if len(buf) == size else b""


def drain_client(conn, stop_event, send_lock):
    try:
        while not stop_event.is_set() and not shutdown_event.is_set():
            head = recv_exact(conn, 2, stop_event)
            if len(head) < 2:
                break
            opcode = head[0] & 0x0F
            masked = (head[1] & 0x80) != 0
            length = head[1] & 0x7F
            if length == 126:
                ext = recv_exact(conn, 2, stop_event)
                if len(ext) < 2:
                    break
                length = struct.unpack("!H", ext)[0]
            elif length == 127:
                ext = recv_exact(conn, 8, stop_event)
                if len(ext) < 8:
                    break
                length = struct.unpack("!Q", ext)[0]
            if length > 65536:
                break
            mask = recv_exact(conn, 4, stop_event) if masked else b""
            if masked and len(mask) < 4:
                break
            payload = recv_exact(conn, length, stop_event) if length > 0 else b""
            if len(payload) < length:
                break
            if masked and mask:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if opcode == 0x8:
                break
            if opcode == 0x9:
                with send_lock:
                    conn.sendall(ws_frame(0xA, payload))
    except OSError:
        pass
    finally:
        stop_event.set()


def start_capture(encoding, monitor):
    parec = None
    ffmpeg = None
    try:
        parec = subprocess.Popen(
            [
                "parec",
                "--raw",
                "-d",
                monitor,
                "--format=s16le",
                f"--rate={RATE}",
                f"--channels={CHANNELS}",
                f"--latency-msec={FRAME_MS}",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )
        if encoding == "opus":
            ffmpeg = subprocess.Popen(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-fflags",
                    "nobuffer",
                    "-flags",
                    "low_delay",
                    "-probesize",
                    "32",
                    "-analyzeduration",
                    "0",
                    "-f",
                    "s16le",
                    "-ar",
                    str(RATE),
                    "-ac",
                    str(CHANNELS),
                    "-i",
                    "pipe:0",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "96k",
                    "-application",
                    "lowdelay",
                    "-frame_duration",
                    str(FRAME_MS),
                    "-f",
                    "ogg",
                    "-page_duration",
                    str(FRAME_MS * 1000),
                    "-flush_packets",
                    "1",
                    "pipe:1",
                ],
                stdin=parec.stdout,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
            )
            if parec.stdout is not None:
                parec.stdout.close()
        time.sleep(0.05)
        if parec.poll() is not None or (ffmpeg is not None and ffmpeg.poll() is not None):
            stop_process(ffmpeg)
            stop_process(parec)
            return None, None
        return parec, ffmpeg
    except OSError:
        stop_process(ffmpeg)
        stop_process(parec)
        return None, None


def stream_pcm(conn, parec, stop_event, send_lock):
    last_sent = time.monotonic()
    pcm_buf = b""
    had_audio = False
    silent_run = 0
    assert parec.stdout is not None
    fd = parec.stdout.fileno()
    while not stop_event.is_set() and not shutdown_event.is_set():
        ready, _, _ = select.select([fd], [], [], 0.25)
        now = time.monotonic()
        if not ready:
            if now - last_sent >= KEEPALIVE_SECONDS:
                with send_lock:
                    conn.sendall(ws_frame(0x9))
                last_sent = now
            continue
        piece = os.read(fd, FRAME_BYTES)
        if not piece or stop_event.is_set() or shutdown_event.is_set():
            break
        pcm_buf += piece
        while len(pcm_buf) >= FRAME_BYTES and not stop_event.is_set() and not shutdown_event.is_set():
            chunk = pcm_buf[:FRAME_BYTES]
            pcm_buf = pcm_buf[FRAME_BYTES:]
            if any(chunk):
                had_audio = True
                silent_run = 0
                with send_lock:
                    conn.sendall(ws_frame(0x2, chunk))
                last_sent = now
            elif had_audio and silent_run < SILENCE_TAIL_FRAMES:
                silent_run += 1
                with send_lock:
                    conn.sendall(ws_frame(0x2, chunk))
                last_sent = now
            elif now - last_sent >= KEEPALIVE_SECONDS:
                with send_lock:
                    conn.sendall(ws_frame(0x9))
                last_sent = now


def stream_opus(conn, ffmpeg, stop_event, send_lock):
    demuxer = OggOpusDemuxer()
    last_sent = time.monotonic()
    assert ffmpeg.stdout is not None
    fd = ffmpeg.stdout.fileno()
    while not stop_event.is_set() and not shutdown_event.is_set():
        ready, _, _ = select.select([fd], [], [], 0.25)
        now = time.monotonic()
        if not ready:
            if now - last_sent >= KEEPALIVE_SECONDS:
                with send_lock:
                    conn.sendall(ws_frame(0x9))
                last_sent = now
            continue
        piece = os.read(fd, 8192)
        if not piece or stop_event.is_set() or shutdown_event.is_set():
            break
        for pkt in demuxer.feed(piece):
            if stop_event.is_set() or shutdown_event.is_set():
                break
            with send_lock:
                conn.sendall(ws_frame(0x2, pkt))
            last_sent = now


def send_http_error(conn, status_line):
    try:
        conn.sendall(f"HTTP/1.1 {status_line}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode("ascii"))
    except OSError:
        pass


def handle_client(conn, expected_token=None, hold_handshake=False):
    stop_event = threading.Event()
    parec = None
    ffmpeg = None
    reader = None
    handshake_held = hold_handshake
    stream_slot_held = False

    def release_handshake():
        nonlocal handshake_held
        if handshake_held:
            handshake_held = False
            handshake_slots.release()

    try:
        target, headers = read_http_request(conn)
        if target is None or headers is None:
            return
        try:
            parsed = urllib.parse.urlsplit(target)
        except ValueError:
            send_http_error(conn, "400 Bad Request")
            return
        if parsed.path not in ("/audio", "/health"):
            send_http_error(conn, "404 Not Found")
            return
        if expected_token is None:
            try:
                expected_token = read_token()
            except OSError:
                send_http_error(conn, "503 Service Unavailable")
                return
        auth = headers.get("authorization", "")
        prefix = "Bearer "
        provided = auth[len(prefix):] if auth.startswith(prefix) else ""
        if not provided or not hmac.compare_digest(provided, expected_token):
            send_http_error(conn, "401 Unauthorized")
            return
        if parsed.path == "/health":
            body = json.dumps({"pid": os.getpid(), "start": proc_start_time(os.getpid())}).encode("utf-8")
            conn.sendall(
                (
                    "HTTP/1.1 200 OK\r\n"
                    "Content-Type: application/json\r\n"
                    f"Content-Length: {len(body)}\r\n"
                    "Connection: close\r\n\r\n"
                ).encode("ascii")
                + body
            )
            return
        ws_key = headers.get("sec-websocket-key", "")
        if not ws_key:
            send_http_error(conn, "400 Bad Request")
            return
        try:
            accept = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()).decode("ascii")
        except UnicodeEncodeError:
            send_http_error(conn, "400 Bad Request")
            return

        if not connection_slots.acquire(blocking=False):
            send_http_error(conn, "503 Service Unavailable")
            return
        stream_slot_held = True
        release_handshake()

        query = urllib.parse.parse_qs(parsed.query)
        requested = query.get("encoding", ["opus"])[0]
        encoding = "pcm-s16le" if requested == "pcm" else ("opus" if shutil.which("ffmpeg") else "pcm-s16le")

        monitor = resolve_monitor()
        parec, ffmpeg = start_capture(encoding, monitor)
        if parec is None:
            send_http_error(conn, "503 Service Unavailable")
            return

        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        )
        conn.settimeout(None)
        conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        hello = json.dumps(
            {
                "type": "format",
                "encoding": encoding,
                "sampleRate": RATE,
                "channels": CHANNELS,
                "frameMs": FRAME_MS,
            }
        ).encode("utf-8")
        conn.sendall(response.encode("ascii") + ws_frame(0x1, hello))

        send_lock = threading.Lock()
        reader = threading.Thread(target=drain_client, args=(conn, stop_event, send_lock), daemon=True)
        reader.start()

        if encoding == "opus":
            stream_opus(conn, ffmpeg, stop_event, send_lock)
        else:
            stream_pcm(conn, parec, stop_event, send_lock)
    except OSError:
        pass
    finally:
        stop_event.set()
        stop_process(ffmpeg)
        stop_process(parec)
        try:
            conn.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        if reader is not None:
            reader.join(timeout=2.0)
        try:
            conn.close()
        except OSError:
            pass
        if stream_slot_held:
            connection_slots.release()
        release_handshake()


def main():
    read_token()
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((HOST, PORT))
    srv.listen(MAX_PENDING_HANDSHAKES)
    srv.settimeout(0.5)

    def on_signal(_signum, _frame):
        shutdown_event.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    try:
        while not shutdown_event.is_set():
            try:
                conn, _ = srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            if not handshake_slots.acquire(blocking=False):
                send_http_error(conn, "503 Service Unavailable")
                try:
                    conn.close()
                except OSError:
                    pass
                continue
            try:
                threading.Thread(target=handle_client, args=(conn, None, True), daemon=True).start()
            except RuntimeError:
                handshake_slots.release()
                send_http_error(conn, "503 Service Unavailable")
                try:
                    conn.close()
                except OSError:
                    pass
    finally:
        shutdown_event.set()
        try:
            srv.close()
        except OSError:
            pass


if __name__ == "__main__":
    main()
`

export const vmAudioBootstrapScript = (options: VmAudioBootstrapOptions = {}) => {
  const port = options.port ?? VM_AUDIO_PORT
  const stateDir = options.stateDir ?? DEFAULT_STATE_DIR
  const pulseSocketPath = options.pulseSocketPath ?? PULSE_SOCKET_PATH
  const tokenPath = `${stateDir}/${TOKEN_FILE}`
  const serverPath = `${stateDir}/.hinacode-audio-server.py`
  const metaPath = `${stateDir}/.hinacode-audio.meta`
  const legacyPidPath = `${stateDir}/.hinacode-audio.pid`
  const logPath = `${stateDir}/.hinacode-audio.log`
  const pulseConfigPath = `${stateDir}/.hinacode-pulse-client.conf`
  const serverSource = buildGuestAudioServerPy(port, tokenPath)
  const serverScriptBase64 = Buffer.from(serverSource, "utf8").toString("base64")
  const serverScriptHash = createHash("sha256").update(serverSource, "utf8").digest("hex")

  const supervisorPy = String.raw`import base64
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time

PORT = ${port}
STATE_DIR = ${JSON.stringify(stateDir)}
TOKEN_PATH = ${JSON.stringify(tokenPath)}
SERVER_PATH = ${JSON.stringify(serverPath)}
META_PATH = ${JSON.stringify(metaPath)}
LEGACY_PID_PATH = ${JSON.stringify(legacyPidPath)}
LOG_PATH = ${JSON.stringify(logPath)}
SCRIPT_B64 = ${JSON.stringify(serverScriptBase64)}
SCRIPT_HASH = ${JSON.stringify(serverScriptHash)}
PULSE_SERVER = os.environ.get("HINACODE_PULSE_SERVER", "")
PULSE_CLIENTCONFIG = os.environ.get("HINACODE_PULSE_CLIENTCONFIG", "")
XDG_RUNTIME_DIR = os.environ.get("XDG_RUNTIME_DIR", "")


def proc_start_time(pid):
    try:
        with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="replace") as f:
            data = f.read()
        rparen = data.rfind(")")
        if rparen < 0:
            return None
        fields = data[rparen + 2 :].split()
        return fields[19] if len(fields) > 19 and fields[0] != "Z" else None
    except OSError:
        return None


def proc_cmdline(pid):
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            raw = f.read()
        if not raw:
            return None
        return [part.decode("utf-8", errors="replace") for part in raw.rstrip(b"\x00").split(b"\x00")]
    except OSError:
        return None


def is_our_audio_server(pid, expected_start):
    if not isinstance(pid, int) or pid <= 1 or pid == os.getpid():
        return False
    if not isinstance(expected_start, str) or not expected_start:
        return False
    if proc_start_time(pid) != expected_start:
        return False
    argv = proc_cmdline(pid)
    if not argv or not os.path.basename(argv[0]).startswith("python"):
        return False
    return SERVER_PATH in argv[1:]


def port_listen_inodes(port):
    want_port = f"{port:04X}"
    inodes = []
    for path in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(path, "r", encoding="utf-8") as f:
                lines = f.read().splitlines()[1:]
        except OSError:
            continue
        for line in lines:
            parts = line.split()
            if len(parts) < 10 or parts[3].upper() != "0A":
                continue
            local_addr = parts[1]
            if ":" not in local_addr:
                continue
            _, hex_port = local_addr.rsplit(":", 1)
            if hex_port.upper() == want_port:
                inodes.append(parts[9])
    return inodes


def pid_socket_inodes(pid):
    inodes = set()
    fd_dir = f"/proc/{pid}/fd"
    try:
        names = os.listdir(fd_dir)
    except OSError:
        return inodes
    for name in names:
        try:
            target = os.readlink(os.path.join(fd_dir, name))
        except OSError:
            continue
        if target.startswith("socket:[") and target.endswith("]"):
            inodes.add(target[8:-1])
    return inodes


def pid_owns_port(pid, port):
    listeners = port_listen_inodes(port)
    if not listeners:
        return False
    owned = pid_socket_inodes(pid)
    return all(inode in owned for inode in listeners)


def probe_health(port, token, expected_pid, expected_start):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5) as conn:
            conn.settimeout(0.5)
            req = (
                "GET /health HTTP/1.1\r\n"
                "Host: 127.0.0.1\r\n"
                f"Authorization: Bearer {token}\r\n"
                "Connection: close\r\n\r\n"
            ).encode("ascii")
            conn.sendall(req)
            chunks = []
            while True:
                data = conn.recv(4096)
                if not data:
                    break
                chunks.append(data)
    except OSError:
        return False
    raw = b"".join(chunks)
    if b"\r\n\r\n" not in raw:
        return False
    head, body = raw.split(b"\r\n\r\n", 1)
    status_line = head.split(b"\r\n", 1)[0].decode("latin1", errors="replace")
    if not status_line.startswith("HTTP/1.1 200"):
        return False
    try:
        info = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return False
    return info.get("pid") == expected_pid and str(info.get("start")) == str(expected_start)


def stop_verified_server(pid, expected_start):
    if not is_our_audio_server(pid, expected_start):
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        return
    for _ in range(40):
        if not is_our_audio_server(pid, expected_start):
            return
        time.sleep(0.05)
    if is_our_audio_server(pid, expected_start):
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            return
        for _ in range(10):
            if not is_our_audio_server(pid, expected_start):
                return
            time.sleep(0.05)


def write_private_file(path, data):
    fd, tmp_path = tempfile.mkstemp(prefix=".hinacode-audio.", dir=STATE_DIR)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp_path, path)
    except Exception:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def remove_quiet(path):
    try:
        os.unlink(path)
    except OSError:
        pass


def dump_log_tail():
    try:
        with open(LOG_PATH, "r", encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()[-20:]
        if lines:
            sys.stderr.write("\n".join(lines) + "\n")
    except OSError:
        pass


def main():
    remove_quiet(LEGACY_PID_PATH)
    with open(TOKEN_PATH, "r", encoding="utf-8") as f:
        token = f.read().strip()
    if not token:
        sys.stderr.write("audio token empty\n")
        sys.exit(1)

    meta = None
    try:
        with open(META_PATH, "r", encoding="utf-8") as f:
            parsed = json.load(f)
        if isinstance(parsed, dict):
            meta = parsed
    except (OSError, ValueError):
        meta = None

    if meta is not None:
        old_pid = meta.get("pid")
        old_start = meta.get("start")
        if is_our_audio_server(old_pid, old_start):
            if (
                meta.get("scriptHash") == SCRIPT_HASH
                and meta.get("pulseServer", "") == PULSE_SERVER
                and meta.get("xdgRuntimeDir", "") == XDG_RUNTIME_DIR
                and pid_owns_port(old_pid, PORT)
                and probe_health(PORT, token, old_pid, old_start)
            ):
                sys.exit(0)
            stop_verified_server(old_pid, old_start)
        remove_quiet(META_PATH)

    if port_listen_inodes(PORT):
        sys.stderr.write(f"Port {PORT} is already in use by another process.\n")
        sys.exit(1)

    write_private_file(SERVER_PATH, base64.b64decode(SCRIPT_B64))
    env = dict(os.environ)
    if PULSE_SERVER:
        env["PULSE_SERVER"] = PULSE_SERVER
        if PULSE_CLIENTCONFIG:
            env["PULSE_CLIENTCONFIG"] = PULSE_CLIENTCONFIG

    with open(LOG_PATH, "wb") as log_file:
        proc = subprocess.Popen(
            ["python3", SERVER_PATH],
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            env=env,
        )

    new_pid = proc.pid
    new_start = proc_start_time(new_pid)
    if new_start is None:
        dump_log_tail()
        sys.stderr.write("VM audio server exited before starting.\n")
        sys.exit(1)

    meta_bytes = json.dumps(
        {
            "pid": new_pid,
            "start": new_start,
            "scriptHash": SCRIPT_HASH,
            "pulseServer": PULSE_SERVER,
            "xdgRuntimeDir": XDG_RUNTIME_DIR,
        }
    ).encode("utf-8")
    write_private_file(META_PATH, meta_bytes)

    for _ in range(40):
        if proc.poll() is not None:
            break
        if (
            is_our_audio_server(new_pid, new_start)
            and pid_owns_port(new_pid, PORT)
            and probe_health(PORT, token, new_pid, new_start)
        ):
            sys.exit(0)
        time.sleep(0.1)

    stop_verified_server(new_pid, new_start)
    remove_quiet(META_PATH)
    dump_log_tail()
    sys.stderr.write(f"VM audio server failed to own and verify port {PORT}.\n")
    sys.exit(1)


if __name__ == "__main__":
    main()
`

  return [
    "set -e",
    "command -v python3 >/dev/null || { echo 'python3 is not installed in the VM' >&2; exit 1; }",
    `[ -f ${shellQuote(tokenPath)} ] || { echo 'audio token missing' >&2; exit 1; }`,
    `chmod 600 ${shellQuote(tokenPath)}`,
    "missing=''",
    'command -v pactl >/dev/null && command -v parec >/dev/null || missing="$missing pulseaudio pulseaudio-utils"',
    'command -v ffmpeg >/dev/null || missing="$missing ffmpeg"',
    'if [ -n "$missing" ]; then',
    "  sudo apt-get update -qq && sudo apt-get install -y -qq --no-install-recommends $missing >/dev/null",
    "fi",
    "HINACODE_PULSE_SERVER=''",
    "HINACODE_PULSE_CLIENTCONFIG=''",
    xdgRuntimeDirPreamble(options.runUserBase),
    "if pactl info >/dev/null 2>&1; then",
    `  default_sink=$(pactl get-default-sink 2>/dev/null || pactl info | awk -F': ' '/^Default Sink:/{print $2}')`,
    '  if [ -z "$default_sink" ] || [ "$default_sink" = "n/a" ]; then',
    `    pactl load-module module-null-sink sink_name=${SINK_NAME} rate=${VM_AUDIO_RATE} channels=${VM_AUDIO_CHANNELS} sink_properties=device.description=HinaCode >/dev/null 2>&1 || true`,
    `    pactl set-default-sink ${SINK_NAME} >/dev/null 2>&1 || true`,
    "  fi",
    `elif [ -S ${shellQuote(pulseSocketPath)} ] && PULSE_SERVER=${shellQuote(`unix:${pulseSocketPath}`)} pactl info >/dev/null 2>&1; then`,
    `  HINACODE_PULSE_SERVER=${shellQuote(`unix:${pulseSocketPath}`)}`,
    '  if [ -n "${XDG_RUNTIME_DIR:-}" ]; then',
    '    mkdir -p "$XDG_RUNTIME_DIR/pulse" && chmod 700 "$XDG_RUNTIME_DIR/pulse"',
    '    if ! [ -S "$XDG_RUNTIME_DIR/pulse/native" ] || ! PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl list short modules 2>/dev/null | grep -Fq "socket=$XDG_RUNTIME_DIR/pulse/native"; then',
    '      PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl load-module module-native-protocol-unix "socket=$XDG_RUNTIME_DIR/pulse/native" >/dev/null',
    "    fi",
    "    pactl info >/dev/null",
    "  fi",
    `  default_sink=$(PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl get-default-sink 2>/dev/null || PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl info | awk -F': ' '/^Default Sink:/{print $2}')`,
    '  if [ -z "$default_sink" ] || [ "$default_sink" = "n/a" ]; then',
    `    PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl load-module module-null-sink sink_name=${SINK_NAME} rate=${VM_AUDIO_RATE} channels=${VM_AUDIO_CHANNELS} sink_properties=device.description=HinaCode >/dev/null 2>&1 || true`,
    `    PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl set-default-sink ${SINK_NAME} >/dev/null 2>&1 || true`,
    "  fi",
    '  if [ -n "${XDG_RUNTIME_DIR:-}" ]; then',
    "    HINACODE_PULSE_SERVER=''",
    "  fi",
    "else",
    "  command -v pulseaudio >/dev/null || sudo apt-get install -y -qq --no-install-recommends pulseaudio >/dev/null",
    "  pulseaudio --daemonize=yes --exit-idle-time=-1 --disallow-exit=yes \\",
    '    --load="module-native-protocol-unix" \\',
    `    --load=${shellQuote(`module-native-protocol-unix socket=${pulseSocketPath}`)} \\`,
    `    --load="module-null-sink sink_name=${SINK_NAME} rate=${VM_AUDIO_RATE} channels=${VM_AUDIO_CHANNELS} sink_properties=device.description=HinaCode" \\`,
    `    --load="module-always-sink" -n`,
    `  HINACODE_PULSE_SERVER=${shellQuote(`unix:${pulseSocketPath}`)}`,
    `  for _ in $(seq 20); do PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl info >/dev/null 2>&1 && break; sleep 0.1; done`,
    `  PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl info >/dev/null`,
    `  PULSE_SERVER="$HINACODE_PULSE_SERVER" pactl set-default-sink ${SINK_NAME} >/dev/null 2>&1 || true`,
    "fi",
    'if [ -n "$HINACODE_PULSE_SERVER" ]; then',
    "  umask 077",
    `  printf 'default-server = %s\\nautospawn = no\\n' "$HINACODE_PULSE_SERVER" > ${shellQuote(pulseConfigPath)}`,
    `  HINACODE_PULSE_CLIENTCONFIG=${shellQuote(pulseConfigPath)}`,
    "else",
    `  rm -f ${shellQuote(pulseConfigPath)}`,
    "fi",
    "export HINACODE_PULSE_SERVER HINACODE_PULSE_CLIENTCONFIG",
    "python3 - <<'HINACODE_AUDIO_SUPERVISOR'",
    supervisorPy,
    "HINACODE_AUDIO_SUPERVISOR",
  ].join("\n")
}

const normalizeRawData = (data: RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

interface ConnectError {
  readonly _tag: "VmAudioConnectError"
  readonly message: string
  readonly retryable: boolean
  readonly authRejected?: boolean
}

const connectWs = (
  createSocket: () => WebSocket,
  onFrame: (payload: Buffer) => void,
): Effect.Effect<VmAudioLink, ConnectError> =>
  Effect.callback<VmAudioLink, ConnectError>((resume) => {
    const ws = createSocket()
    let settled = false
    let format: typeof AudioFormatFrame.Type | undefined
    let resolveEnded: ((reason: string) => void) | undefined
    const ended = new Promise<string>((resolve) => {
      resolveEnded = resolve
    })
    const finishEnded = (reason: string) => {
      const done = resolveEnded
      resolveEnded = undefined
      done?.(reason)
    }
    const helloTimer = setTimeout(() => {
      failOpen("The VM audio stream did not announce its audio format in time.", true)
    }, AUDIO_HANDSHAKE_TIMEOUT_MS)

    const clearHelloTimer = () => clearTimeout(helloTimer)

    const failOpen = (message: string, retryable: boolean, authRejected = false) => {
      if (settled) return
      settled = true
      clearHelloTimer()
      ws.terminate()
      resume(Effect.fail({ _tag: "VmAudioConnectError", message, retryable, authRejected }))
    }

    const emitFrame = (raw: RawData, negotiated: typeof AudioFormatFrame.Type) => {
      const buffer = normalizeRawData(raw)
      if (negotiated.encoding === "pcm-s16le") {
        const stride = negotiated.channels * 2
        const aligned = buffer.length - (buffer.length % stride)
        if (aligned > 0) onFrame(aligned === buffer.length ? buffer : buffer.subarray(0, aligned))
        return
      }
      if (buffer.length > 0) onFrame(buffer)
    }

    ws.on("message", (raw: RawData, isBinary: boolean) => {
      if (format === undefined) {
        if (settled) return
        if (isBinary) {
          failOpen("The VM audio server sent audio before announcing its format.", false)
          return
        }
        const parsed = decodeFormatFrame(normalizeRawData(raw).toString("utf8"))
        if (parsed._tag === "None") {
          failOpen("The VM audio server announced an unsupported format.", false)
          return
        }
        format = parsed.value
        settled = true
        clearHelloTimer()
        resume(
          Effect.succeed({
            encoding: format.encoding,
            rate: format.sampleRate,
            channels: format.channels,
            frameMs: format.frameMs,
            ended,
            close: () => {
              finishEnded("The VM audio stream was closed.")
              ws.terminate()
            },
          }),
        )
        return
      }
      if (!isBinary) return
      emitFrame(raw, format)
    })

    ws.on("unexpected-response", (_request, response) => {
      const status = response.statusCode ?? 0
      response.resume()
      const retryable = status === 502 || status === 503 || status === 504
      failOpen(
        status === 401
          ? "The VM audio server rejected the session token."
          : `The VM audio server answered HTTP ${status}.`,
        retryable,
        status === 401,
      )
    })

    ws.on("error", (error: Error) => {
      if (!settled) return failOpen(`Could not connect to the VM audio stream: ${error.message}`, true)
      finishEnded("The VM audio stream dropped.")
    })

    ws.on("close", (code: number) => {
      if (!settled) return failOpen(`The VM audio stream closed before opening (code ${code}).`, true)
      finishEnded("The VM audio stream stopped.")
    })

    return Effect.sync(() => {
      if (!settled) {
        settled = true
        clearHelloTimer()
        ws.terminate()
      }
    })
  })

export const prepareBoatAudio = (boat: BoatClient, sandboxId: string) =>
  Effect.gen(function* () {
    const token = randomBytes(32).toString("hex")
    const tokenArchive = encodeTar([
      {
        type: "file",
        path: TOKEN_FILE,
        data: Buffer.from(`${token}\n`, "utf8"),
        mode: 0o600,
        mtime: Math.floor(Date.now() / 1000),
      },
    ])
    yield* boat.putFiles(sandboxId, "/tmp", tokenArchive)
    const result = yield* boat.exec(sandboxId, {
      script: vmAudioBootstrapScript(),
      timeoutSeconds: AUDIO_SETUP_TIMEOUT_SECONDS,
    })
    if (result.exitCode !== 0) {
      const output = Buffer.concat([result.stdout, result.stderr]).toString().trim().slice(-SETUP_OUTPUT_TAIL)
      return yield* Effect.fail({
        _tag: "VmAudioSetupError" as const,
        message: `Starting VM audio failed (exit ${result.exitCode}).${output ? ` ${output}` : ""}`,
      })
    }
    const hostUrl = yield* boat.hostPort(sandboxId, VM_AUDIO_PORT, { public: true, localhost: true })
    return { token, hostUrl } satisfies BoatAudioEndpoint
  })

const audioWsUrl = (hostedUrl: string, encoding: VmAudioEncoding): string | undefined => {
  const parsed = URL.parse(hostedUrl)
  if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined
  parsed.protocol = parsed.protocol === "http:" ? "ws:" : "wss:"
  const basePath = parsed.pathname.replace(/\/+$/, "")
  parsed.pathname = `${basePath}/audio`
  parsed.search = `encoding=${encodingQuery(encoding)}`
  parsed.hash = ""
  return parsed.toString()
}

const SBX_AUDIO_UNSUPPORTED = "This VM template does not stream audio. Update the sbx template to enable sound."

const mapSbxTunnelAudioError = (error: SbxError | SandboxGoneError) => {
  if (error._tag === "SandboxGoneError") return error
  if (error.message.startsWith("sbx: ") && /refused|nothing is listening|502|bad gateway/i.test(error.message)) {
    return { _tag: "VmAudioConnectError" as const, message: SBX_AUDIO_UNSUPPORTED, retryable: false }
  }
  return error
}

export const openSbxAudio = (
  sbx: SbxClient,
  sandboxId: string,
  encoding: VmAudioEncoding,
  onFrame: (payload: Buffer) => void,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { socket, head } = yield* restore(
        sbx.tunnel(sandboxId, VM_AUDIO_PORT, { passive: true }).pipe(Effect.mapError(mapSbxTunnelAudioError)),
      )
      if (head.length > 0) socket.unshift(head)
      return yield* restore(
        connectWs(
          () =>
            new WebSocket(`ws://127.0.0.1/audio?encoding=${encodingQuery(encoding)}`, {
              createConnection: () => socket,
              handshakeTimeout: AUDIO_HANDSHAKE_TIMEOUT_MS,
              maxPayload: AUDIO_WS_MAX_PAYLOAD_BYTES,
            }),
          onFrame,
        ),
      ).pipe(Effect.onError(() => Effect.sync(() => socket.destroy())))
    }),
  )

export const openBoatAudio = (
  endpoint: BoatAudioEndpoint,
  encoding: VmAudioEncoding,
  onFrame: (payload: Buffer) => void,
) =>
  Effect.gen(function* () {
    const wsUrl = audioWsUrl(endpoint.hostUrl, encoding)
    if (wsUrl === undefined) {
      return yield* Effect.fail<ConnectError>({
        _tag: "VmAudioConnectError",
        message: "boat returned an invalid audio host URL.",
        retryable: false,
      })
    }
    const dialOnce = () =>
      connectWs(
        () =>
          new WebSocket(wsUrl, {
            headers: { authorization: `Bearer ${endpoint.token}` },
            handshakeTimeout: AUDIO_HANDSHAKE_TIMEOUT_MS,
            maxPayload: AUDIO_WS_MAX_PAYLOAD_BYTES,
          }),
        onFrame,
      )
    const attempt = (index: number): Effect.Effect<VmAudioLink, ConnectError> =>
      dialOnce().pipe(
        Effect.catch((error) => {
          const delay = BOAT_CONNECT_BACKOFF_MS[index]
          return error.retryable && delay !== undefined
            ? Effect.sleep(`${delay} millis`).pipe(Effect.andThen(attempt(index + 1)))
            : Effect.fail(error)
        }),
      )
    return yield* attempt(0)
  })
