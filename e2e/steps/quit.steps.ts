import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { Then, When } from "../support/fixtures.ts"
import { isAlive } from "../support/listener.ts"
import { rpc } from "../support/rpc.ts"

const SERVER = `const s = require("net").createServer().listen(0, "127.0.0.1", () => {
  require("fs").writeFileSync(process.argv[1], process.pid + " " + s.address().port)
})`

const agentThatLeavesServer = (repo: string, report: string) => `#!/bin/sh
[ "$(pwd -P)" = "$(cd '${repo}' && pwd -P)" ] || exit 1
[ -e '${report}' ] || nohup '${process.execPath}' -e '${SERVER}' '${report}' >/dev/null 2>&1 &
exit 1
`

When(
  "an agent leaves a server running in the thread {string}",
  async ({ app, names, repo, threadIds, listeners }, thread) => {
    const claude = join(app.userData, names.of("agent"))
    const report = join(app.userData, names.of("agent-server"))
    writeFileSync(claude, agentThatLeavesServer(repo, report), { mode: 0o755 })
    const { providerBinary } = await rpc(app.page, "settings.get", undefined)
    await rpc(app.page, "settings.set", { providerBinary: { ...providerBinary, claude } })
    await rpc(app.page, "threads.send", { threadId: threadIds.get(thread)!, prompt: "Start the server" })
    await expect.poll(() => existsSync(report) && readFileSync(report, "utf8")).toMatch(/^\d+ \d+$/)
    const [pid = -1, port = -1] = readFileSync(report, "utf8").split(" ").map(Number)
    listeners.set("agent", { pid, port })
  },
)

Then("the server the agent left running has exited", async ({ listeners }) => {
  await expect.poll(() => isAlive(listeners.get("agent")!.pid)).toBe(false)
})

Then("the server from my repository is still running", async ({ listeners }) => {
  expect(isAlive(listeners.get("repository")!.pid)).toBe(true)
})
