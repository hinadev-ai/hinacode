import { PUBLISH_ARTIFACT_TOOL, publishedArtifactId } from "../../../../shared/agent.ts"
import type { McpResult, MockStep } from "../play.ts"
import { say } from "./transcript.ts"

const POLL_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>API Design Poll</title>
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; padding: 24px 16px; font: 15px/1.5 system-ui, sans-serif; background: var(--background); color: var(--foreground); }
      main { max-width: 560px; margin: 0 auto; display: grid; gap: 16px; }
      h1 { margin: 0; font-size: 20px; line-height: 1.3; }
      p { margin: 0; color: var(--muted-foreground); }
      .decision { padding: 12px 16px; border: 2px solid var(--primary); border-radius: var(--radius, 8px); background: color-mix(in oklab, var(--primary) 14%, transparent); font-weight: 600; overflow-wrap: anywhere; }
      .decision[hidden] { display: none; }
      ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
      button { width: 100%; min-width: 0; display: grid; gap: 2px; padding: 12px 16px; border: 1px solid var(--border); border-radius: var(--radius, 8px); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      button:hover { border-color: var(--muted-foreground); }
      button[aria-pressed="true"] { border-color: var(--primary); background: color-mix(in oklab, var(--primary) 14%, transparent); }
      button strong { font-weight: 600; }
      button span { font-size: 13px; color: var(--muted-foreground); overflow-wrap: anywhere; }
      .vote { font-size: 13px; }
    </style>
  </head>
  <body>
    <main>
      <h1>API Design Poll</h1>
      <p>Pick the design the agent should build. Your vote is saved with this page.</p>
      <div class="decision" id="decision" role="status" hidden></div>
      <ul id="options"></ul>
      <p class="vote" id="vote">No vote yet.</p>
    </main>
    <script type="module">
      const options = [
        { choice: "REST", detail: "Resources and HTTP verbs that any proxy can cache." },
        { choice: "GraphQL", detail: "One endpoint where each client asks for the fields it needs." },
        { choice: "gRPC", detail: "Typed contracts and streaming over HTTP/2." },
      ]
      const { data } = window.hinacode
      const list = document.getElementById("options")
      const vote = document.getElementById("vote")
      const decision = document.getElementById("decision")

      const buttons = options.map(({ choice, detail }) => {
        const button = document.createElement("button")
        button.type = "button"
        button.dataset.choice = choice
        button.setAttribute("aria-pressed", "false")
        const name = document.createElement("strong")
        name.textContent = choice
        const note = document.createElement("span")
        note.textContent = detail
        button.append(name, note)
        button.addEventListener("click", () =>
          data.set("votes", "developer", { choice }).catch((error) => {
            vote.textContent = error.message
          }),
        )
        const item = document.createElement("li")
        item.append(button)
        list.append(item)
        return button
      })

      data.subscribe("votes", (records) => {
        const mine = records.find((record) => record.key === "developer")
        const chosen = mine === undefined ? null : mine.value.choice
        for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.choice === chosen))
        vote.textContent = chosen === null ? "No vote yet." : "You voted for " + chosen + "."
      })

      data.subscribe("status", (records) => {
        const found = records.find((record) => record.key === "decision")
        decision.hidden = found === undefined
        decision.textContent = found === undefined ? "" : String(found.value.text)
      })
    </script>
  </body>
</html>
`

const mcp = (name: string, input: Record<string, unknown>, next?: (result: McpResult) => Array<MockStep>): MockStep =>
  next === undefined ? { type: "mcp", name, input } : { type: "mcp", name, input, next }

const votedChoice = ({ output, isError }: McpResult) => {
  if (isError) return undefined
  try {
    const records: unknown = JSON.parse(output)
    if (!Array.isArray(records)) return undefined
    const vote = records.find((record) => record?.key === "developer") ?? records[0]
    const choice: unknown = vote?.value?.choice
    return typeof choice === "string" ? choice : undefined
  } catch {
    return undefined
  }
}

export const pollSteps = (pollId: string | undefined, published: (id: string) => void): Array<MockStep> => {
  if (pollId === undefined) {
    return [
      ...say("Setting up a poll on the three API designs.\n\n"),
      mcp(
        PUBLISH_ARTIFACT_TOOL,
        { title: "API Design Poll", files: [{ path: "index.html", content: POLL_PAGE }], auto_open: true },
        (result) => {
          const id = result.isError ? null : publishedArtifactId(result.output)
          if (id === null) return say("Publishing the poll failed.")
          published(id)
          return say("Vote in the side panel, then tell me to go with your pick.")
        },
      ),
    ]
  }
  return [
    mcp("read_artifact_data", { id: pollId, collection: "votes" }, (result) => {
      const choice = votedChoice(result)
      return [
        mcp("write_artifact_data", {
          id: pollId,
          collection: "status",
          key: "decision",
          value: { text: choice === undefined ? "No vote yet." : `Going with ${choice}.` },
        }),
        ...say(choice === undefined ? "There is no vote yet." : `You picked ${choice}, so I am going with ${choice}.`),
      ]
    }),
  ]
}
