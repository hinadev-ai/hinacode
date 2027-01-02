import { execFile, spawn } from "node:child_process"
import { createServer } from "node:http"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { text } from "node:stream/consumers"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { parseArgs, redact } from "./command.mjs"
import { launcherFiles, launcherName } from "./launcher.ts"

const redacted = async (secrets: ReadonlyArray<string>, chunks: ReadonlyArray<string>) => {
  const stream = redact(secrets)
  const output = text(stream)
  for (const chunk of chunks) stream.write(chunk)
  stream.end()
  return output
}

describe("redact", () => {
  test("replaces a value however the output is split into chunks", async () => {
    const output = "key=s3cret-value, again s3cret-value."
    for (let size = 1; size <= output.length; size++) {
      const chunks = output.match(new RegExp(`.{1,${size}}`, "g"))!
      expect(await redacted(["s3cret-value"], chunks)).toBe("key=[redacted], again [redacted].")
    }
  })

  test("keeps output that only starts like a value", async () => {
    expect(await redacted(["s3cret-value"], ["s3cret-", "vault s3c"])).toBe("s3cret-vault s3c")
  })

  test.each([
    ["starts with", "abc"],
    ["contains", "cde"],
  ])("hides all of a value that %s another, however it is split", async (_, inner) => {
    const output = `abcdef ${inner} abcdef`
    for (let size = 1; size <= output.length; size++) {
      const chunks = output.match(new RegExp(`.{1,${size}}`, "g"))!
      expect(await redacted([inner, "abcdef"], chunks)).toBe("[redacted] [redacted] [redacted]")
    }
  })

  test("hides a short value that ends the output where a longer one could continue", async () => {
    expect(await redacted(["abc", "abcdef"], ["x abc"])).toBe("x [redacted]")
  })
})

describe("parseArgs", () => {
  test("maps variables to secrets and leaves the command alone", () => {
    expect(parseArgs(["--env", "A", "--env", "B=demo.token", "--", "run", "--env", "C", "--", "x"])).toEqual({
      env: [
        { variable: "A", secret: "A" },
        { variable: "B", secret: "demo.token" },
      ],
      command: ["run", "--env", "C", "--", "x"],
    })
  })

  test.each([[[]], [["--env", "A"]], [["--env", "A", "--"]], [["--", "run"]], [["--env", "demo.token", "--", "run"]]])(
    "refuses %j",
    (args) => {
      expect(() => parseArgs(args)).toThrow("usage: secret")
    },
  )
})

describe.skipIf(process.platform === "win32")("the launcher", () => {
  const folder = mkdtempSync(join(tmpdir(), "kk secret's command-"))
  const launcher = join(folder, launcherName)
  const server = createServer((request, response) => {
    const allowed = request.headers.authorization === "Bearer turn-token"
    const value = request.url === "/secret/BINARY" ? "s3cret\0value" : "s3cret-value"
    response.writeHead(allowed ? 200 : 401).end(JSON.stringify({ value, error: "no" }))
  })
  const run = (...command: ReadonlyArray<string>) =>
    new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) =>
      execFile(launcher, ["--env", "TOKEN", "--", ...command], (error, stdout, stderr) =>
        resolve({ code: error?.code ?? 0, stdout, stderr }),
      ),
    )

  beforeAll(async () => {
    await once(server.listen(0, "127.0.0.1"), "listening")
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/secret`
    for (const { name, content, mode } of launcherFiles({ url, token: "turn-token" }))
      writeFileSync(join(folder, name), content, { mode })
  })
  afterAll(() => {
    server.close()
    rmSync(folder, { recursive: true, force: true })
  })

  test("passes on the exit code and both output streams", async () => {
    expect(await run("sh", "-c", 'echo "out $TOKEN"; echo "err $TOKEN" >&2; exit 7')).toEqual({
      code: 7,
      stdout: "out [redacted]\n",
      stderr: "err [redacted]\n",
    })
  })

  test("hides its own connection from the command it runs", async () => {
    const { stdout } = await run("env")
    expect(stdout).toContain("TOKEN=[redacted]")
    expect(stdout).not.toMatch(/HINACODE_SECRET|^ELECTRON_RUN_AS_NODE=/m)
  })

  test("refuses a binary value without printing it", async () => {
    const { stderr } = await new Promise<{ stderr: string }>((resolve) =>
      execFile(launcher, ["--env", "BINARY", "--", "true"], (_error, _stdout, stderr) => resolve({ stderr })),
    )
    expect(stderr).toBe("secret: BINARY is binary data, which an environment variable cannot hold.\n")
  })

  test("exits 127 when the command does not exist", async () => {
    expect(await run("no-such-command-here")).toMatchObject({ code: 127, stdout: "" })
  })

  test("stops the command when it is stopped", async () => {
    const child = spawn(launcher, ["--env", "TOKEN", "--", "sh", "-c", "echo up; exec sleep 60"])
    await once(child.stdout, "data")
    child.kill("SIGTERM")
    expect(await once(child, "exit")).toEqual([143, null])
  })

  test("survives a reader that closes early", async () => {
    const piped = await new Promise<string>((resolve) =>
      execFile("sh", ["-c", `"$0" --env TOKEN -- yes | head -n 1`, launcher], (_error, stdout) => resolve(stdout)),
    )
    expect(piped).toBe("y\n")
  })
})
