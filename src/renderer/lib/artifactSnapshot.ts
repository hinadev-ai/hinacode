import type { Artifact, SheetWorkbook } from "../../shared/artifact.ts"
import { snapshotArtifactHtml } from "../../shared/artifactHtml.ts"
import type { ArtifactSnapshot, SnapshotFile } from "../../shared/artifactShare.ts"
import { FALLBACK_THEMES, parseArtifactTheme } from "../../shared/artifactTheme.ts"
import { escapeText, themedDocumentHtml } from "../../shared/documentPrint.ts"
import { cellDisplayText, formatAddress, tabBounds } from "@hinacode/artifacts/sheet-model"
import { liveDocument, liveDocumentKey } from "../components/documentEditor/liveDocuments.ts"
import { liveSheet, liveSheetKey } from "../components/sheet/liveSheets.ts"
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

interface ShareSource {
  readonly entry: string
  readonly assets: ReadonlyArray<SnapshotFile>
  readonly render: (theme: string) => string | Promise<string>
}

const pageSource = async (artifact: Artifact): Promise<ShareSource> => {
  const options = { environment: artifact.environmentId }
  const read = (path: string) => callPromise("artifacts.file", { id: artifact.id, path }, options)
  const [records, page, assets] = await Promise.all([
    callPromise("artifacts.readData", { id: artifact.id }, options),
    read(artifact.entry),
    Promise.all(
      artifact.files
        .filter(({ path }) => path !== artifact.entry)
        .map(async ({ path, type }) => ({ path, type, base64: base64Of((await read(path)).dataUrl) })),
    ),
  ])
  const html = await blobFromDataUrl(page.dataUrl).text()
  return {
    entry: artifact.entry,
    assets,
    render: (theme) => snapshotArtifactHtml(html, parseArtifactTheme(theme), records),
  }
}

const documentSource = async (artifact: Artifact): Promise<ShareSource> => {
  const open = liveDocument(liveDocumentKey(artifact.environmentId, artifact.id))
  if (open === undefined) throw new Error(m.documents_export_not_ready())
  const body = await open.html()
  return { entry: "index.html", assets: [], render: (theme) => themedDocumentHtml(artifact.title, body, theme) }
}

const WHITEBOARD_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"

const whiteboardSource = async (artifact: Artifact): Promise<ShareSource> => {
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
  const render = async (theme: string) => {
    const dark = parseArtifactTheme(theme)?.scheme === "dark"
    const svg = await exportToSvg({
      elements: elements.filter((element) => !element.isDeleted),
      appState: { exportBackground: true, exportWithDarkMode: dark, viewBackgroundColor: "#ffffff" },
      files: (scene.files ?? {}) as never,
      exportPadding: 32,
    })
    const background = dark ? "#121212" : "#ffffff"
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${WHITEBOARD_POLICY}"><title>${escapeText(artifact.title)}</title><style>html, body { margin: 0; background: ${background}; } body { display: grid; place-items: center; min-height: 100vh; } svg { display: block; max-width: 100vw; height: auto; }</style></head><body>${svg.outerHTML}</body></html>`
  }
  return { entry: "index.html", assets: [], render }
}

const renderSheetTables = (workbook: SheetWorkbook) =>
  workbook.tabs
    .map((tab) => {
      const { rows, columns } = tabBounds(tab)
      if (rows === 0 || columns === 0) {
        return `<section><h2>${escapeText(tab.name)}</h2><p class="empty">Empty sheet</p></section>`
      }
      const trs: string[] = []
      for (let row = 0; row < rows; row += 1) {
        const tds: string[] = []
        for (let column = 0; column < columns; column += 1) {
          const cell = tab.cells[formatAddress(row, column)]
          const tag = row === 0 && (tab.frozenRows ?? 0) > 0 ? "th" : "td"
          const style: string[] = []
          if (cell?.format?.bold) style.push("font-weight:600")
          if (cell?.format?.italic) style.push("font-style:italic")
          if (cell?.format?.align) style.push(`text-align:${cell.format.align}`)
          const attr = style.length > 0 ? ` style="${style.join(";")}"` : ""
          tds.push(`<${tag}${attr}>${escapeText(cellDisplayText(cell))}</${tag}>`)
        }
        trs.push(`<tr>${tds.join("")}</tr>`)
      }
      return `<section><h2>${escapeText(tab.name)}</h2><div class="wrap"><table><tbody>${trs.join("")}</tbody></table></div></section>`
    })
    .join("")

const sheetSource = async (artifact: Artifact): Promise<ShareSource> => {
  const open = liveSheet(liveSheetKey(artifact.environmentId, artifact.id))
  const workbook =
    open !== undefined
      ? await open.workbook()
      : (await callPromise("artifacts.readSheet", { id: artifact.id }, { environment: artifact.environmentId }))
          .workbook
  const render = (theme: string) => {
    const dark = parseArtifactTheme(theme)?.scheme === "dark"
    const bg = dark ? "#121212" : "#ffffff"
    const fg = dark ? "#f4f4f5" : "#18181b"
    const muted = dark ? "#27272a" : "#f4f4f5"
    const border = dark ? "#3f3f46" : "#e4e4e7"
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${WHITEBOARD_POLICY}"><title>${escapeText(artifact.title)}</title><style>body{margin:0;padding:24px;background:${bg};color:${fg};font:13px/1.45 system-ui,sans-serif}h1{font-size:18px;margin:0 0 16px}h2{font-size:14px;margin:20px 0 8px}.wrap{overflow-x:auto}table{border-collapse:collapse;width:max-content;min-width:100%}th,td{border:1px solid ${border};padding:6px 10px;text-align:left;white-space:nowrap}th{background:${muted};font-weight:600}.empty{opacity:.6}</style></head><body><h1>${escapeText(artifact.title)}</h1>${renderSheetTables(workbook)}</body></html>`
  }
  return { entry: "index.html", assets: [], render }
}

const shareSource = (artifact: Artifact) => {
  switch (artifact.kind) {
    case "document":
      return documentSource(artifact)
    case "whiteboard":
      return whiteboardSource(artifact)
    case "sheet":
      return sheetSource(artifact)
    default:
      return pageSource(artifact)
  }
}

const entryFile = async (source: ShareSource, theme: string) => htmlFile(source.entry, await source.render(theme))

const snapshotOf = async (artifact: Artifact, source: ShareSource, theme: string): Promise<ArtifactSnapshot> => ({
  title: artifact.title,
  entry: source.entry,
  files: [await entryFile(source, theme), ...source.assets],
})

export const artifactSnapshot = async (artifact: Artifact, theme: string) =>
  snapshotOf(artifact, await shareSource(artifact), theme)

export const artifactShare = async (artifact: Artifact, theme: string) => {
  const source = await shareSource(artifact)
  const snapshot = await snapshotOf(artifact, source, theme)
  if (parseArtifactTheme(theme)?.scheme !== "dark") return { snapshot }
  const lightEntry = await entryFile(source, JSON.stringify(FALLBACK_THEMES.light)).catch(() => undefined)
  return lightEntry === undefined ? { snapshot } : { snapshot, lightEntry }
}
