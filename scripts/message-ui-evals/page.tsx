import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { createRoot } from "react-dom/client"
import { defaultClientSettings } from "../../src/shared/domain.ts"
import { MessageUiScope } from "../../src/renderer/lib/messageUi.ts"
import "../../src/renderer/index.css"

Object.defineProperty(window, "hinacode", {
  value: {
    rpc: (method: string) =>
      method === "clientSettings.get"
        ? Promise.resolve({ result: defaultClientSettings })
        : method === "media.check"
          ? Promise.resolve({ result: { status: "ready", readable: true } })
          : method === "media.read"
            ? Promise.resolve({ result: { dataUrl: "data:text/vtt,WEBVTT" } })
            : new Promise(() => undefined),
    onEvent: () => () => undefined,
    pathForFile: () => "",
    liquidGlass: false,
    runtime: { kind: "web" },
  },
})

const { Markdown } = await import("../../src/renderer/components/Markdown.tsx")
const container = document.querySelector("#reply")!
container.className = "bg-background p-4 text-foreground"
const root = createRoot(container)

Object.assign(window, {
  showReply: (id: string, text: string, dark: boolean) => {
    document.documentElement.classList.toggle("dark", dark)
    const Reply = () => (
      <MessageUiScope value={{ part: id, threadId: "eval" }}>
        <Markdown text={text} />
      </MessageUiScope>
    )
    const router = createRouter({
      routeTree: createRootRoute({ component: Reply }),
      history: createMemoryHistory(),
    })
    root.render(<RouterProvider key={id} router={router} />)
  },
})
