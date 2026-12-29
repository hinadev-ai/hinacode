const { app } = require("electron")

const label = process.env.HINACODE_DOGFOOD_LABEL
const text = JSON.stringify(label)
const css = `body::after {
  content: ${text}; position: fixed; top: 0; left: 50%; transform: translateX(-50%); z-index: 2147483647;
  max-width: 60vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none;
  padding: 0 8px; border-radius: 0 0 5px 5px; background: #f59e0b; color: #1c1300; font: 600 10px/13px sans-serif;
}`

if (process.platform === "linux")
  app.once("will-finish-launching", () => app.setDesktopName("hinacode-dogfood.desktop"))

app.on("browser-window-created", (_event, window) => {
  const setTitle = window.setTitle.bind(window)
  window.setTitle = (title) => setTitle(`[${label}] ${title}`)
  window.setTitle(window.getTitle())
  window.on("page-title-updated", (event, title) => {
    event.preventDefault()
    window.setTitle(title)
  })
  window.webContents.on("did-finish-load", () => {
    void window.webContents.insertCSS(css)
    if (process.connected) process.send("ready", () => process.connected && process.disconnect())
  })
})
