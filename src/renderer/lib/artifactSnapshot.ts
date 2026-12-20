import type { Artifact } from "../../shared/artifact.ts"
import { snapshotArtifactHtml } from "../../shared/artifactHtml.ts"
import type { ArtifactSnapshot, SnapshotFile } from "../../shared/artifactShare.ts"
import { parseArtifactTheme } from "../../shared/artifactTheme.ts"
import { escapeText, themedDocumentHtml } from "../../shared/documentPrint.ts"
import { liveDocument, liveDocumentKey } from "../components/documentEditor/liveDocuments.ts"
import { m } from "../paraglide/messages.js"
import { blobFromDataUrl, readAsDataUrl } from "./dataUrl.ts"
import { callPromise } from "./rpc.ts"

const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1)

const HTML_TYPE = "text/html; charset=utf-8"

const htmlFile = async (path: string, html: string): Promise<SnapshotFile> => ({
  path,
  type: HTML_TYPE,
  base64: base64Of(await readAsDataUrl(new Blob([html], { type: HTML_TYPE }))),
})

const pageSnapshot = async (artifact: Artifact, theme: string): Promise<ArtifactSnapshot> => {
  const options = { environment: artifact.environmentId }
  const records = await callPromise("artifacts.readData", { id: artifact.id }, options)
  const files = await Promise.all(
    artifact.files.map(async ({ path, type }) => {
      const { dataUrl } = await callPromise("artifacts.file", { id: artifact.id, path }, options)
      if (path !== artifact.entry) return { path, type, base64: base64Of(dataUrl) }
      const html = await blobFromDataUrl(dataUrl).text()
      return htmlFile(path, snapshotArtifactHtml(html, parseArtifactTheme(theme), records))
    }),
  )
  return { title: artifact.title, entry: artifact.entry, files }
}

const documentSnapshot = async (artifact: Artifact, theme: string): Promise<ArtifactSnapshot> => {
  const open = liveDocument(liveDocumentKey(artifact.environmentId, artifact.id))
  if (open === undefined) throw new Error(m.documents_export_not_ready())
  return {
    title: artifact.title,
    entry: "index.html",
    files: [await htmlFile("index.html", themedDocumentHtml(artifact.title, await open.html(), theme))],
  }
}

const WHITEBOARD_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"

const whiteboardSnapshot = async (artifact: Artifact, theme: string): Promise<ArtifactSnapshot> => {
  const [{ exportToSvg }, { mergeScene }, { EMPTY_SNAPSHOT }, { WHITEBOARD_FONT }, { scene }] = await Promise.all([
    import("@excalidraw/excalidraw"),
    import("../components/whiteboard/excalidrawScene.ts"),
    import("../components/whiteboard/whiteboardScene.ts"),
    import("../components/whiteboard/whiteboardFonts.ts"),
    callPromise("artifacts.readWhiteboard", { id: artifact.id }, { environment: artifact.environmentId }),
  ])
  const elements = mergeScene(EMPTY_SNAPSHOT, scene.elements).elements.map((element) =>
    element.type === "text" ? { ...element, fontFamily: WHITEBOARD_FONT } : element,
  )
  const dark = parseArtifactTheme(theme)?.scheme === "dark"
  const svg = await exportToSvg({
    elements: elements.filter((element) => !element.isDeleted),
    appState: { exportBackground: true, exportWithDarkMode: dark, viewBackgroundColor: "#ffffff" },
    files: (scene.files ?? {}) as never,
    exportPadding: 32,
  })
  const background = dark ? "#121212" : "#ffffff"
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${WHITEBOARD_POLICY}"><title>${escapeText(artifact.title)}</title><style>html, body { margin: 0; background: ${background}; } body { display: grid; place-items: center; min-height: 100vh; } svg { display: block; max-width: 100vw; height: auto; }</style></head><body>${svg.outerHTML}</body></html>`
  return { title: artifact.title, entry: "index.html", files: [await htmlFile("index.html", html)] }
}

export const artifactSnapshot = (artifact: Artifact, theme: string) => {
  switch (artifact.kind) {
    case "document":
      return documentSnapshot(artifact, theme)
    case "whiteboard":
      return whiteboardSnapshot(artifact, theme)
    default:
      return pageSnapshot(artifact, theme)
  }
}
