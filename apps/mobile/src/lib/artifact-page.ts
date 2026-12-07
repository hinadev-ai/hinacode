import type { Artifact } from "@shared/artifact.ts"
import { type ArtifactTheme, injectArtifactTheme, insertAtHeadStart } from "@shared/artifactTheme.ts"
import { Directory, File, Paths } from "expo-file-system"
import { call } from "./connection"

export type StagedPageFile = { readonly path: string; readonly isHtml: boolean }

export type StagedPage = {
  readonly directory: string
  readonly entry: string
  readonly entryPath: string
  readonly versionDirectory: string
  readonly files: ReadonlyArray<StagedPageFile>
}

export type ThemedPage = { readonly directory: string; readonly entry: string }

const BASE64_PREFIX = /^data:[^,]*;base64,/
const HTML_TYPE = /^text\/html(?:\s*;|$)/i
const UTF8_META = '<meta charset="utf-8">'
const VIEWPORT_META = '<meta name="viewport" content="width=device-width, initial-scale=1">'
const HAS_VIEWPORT = /<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i

const fitToPhone = (html: string) => (HAS_VIEWPORT.test(html) ? html : insertAtHeadStart(html, VIEWPORT_META))

let stagings = 0
let themeWrites = 0

const fileIn = (directory: Directory, path: string) => new File(directory, ...path.split("/"))
const directoryUri = (directory: Directory) => (directory.uri.endsWith("/") ? directory.uri : `${directory.uri}/`)

const download = async (artifact: Artifact, server: string | undefined, into: Directory) => {
  const written = await Promise.allSettled(
    artifact.files.map(async ({ path }) => {
      const { dataUrl } = await call("artifacts.file", { id: artifact.id, path }, { server })
      const file = fileIn(into, path)
      file.parentDirectory.create({ intermediates: true, idempotent: true })
      await file.write(dataUrl.replace(BASE64_PREFIX, ""), { encoding: "base64" })
    }),
  )
  const failed = written.find((result) => result.status === "rejected")
  if (failed !== undefined) throw failed.reason
}

const versionOf = (directory: Directory) => /^v(\d+)$/.exec(directory.name)?.[1]

export async function stagePage(artifact: Artifact, server: string | undefined): Promise<StagedPage> {
  const home = new Directory(Paths.cache, "artifact-pages", artifact.id)
  const versionDir = new Directory(home, `v${artifact.version}`)
  const raw = new Directory(versionDir, "raw")
  if (!raw.exists) {
    const staging = new Directory(home, `.staging-${stagings++}`)
    if (staging.exists) staging.delete()
    staging.create({ intermediates: true })
    try {
      await download(artifact, server, staging)
    } catch (cause) {
      if (staging.exists) staging.delete()
      throw cause
    }
    if (raw.exists) {
      staging.delete()
    } else {
      if (versionDir.exists) versionDir.delete()
      versionDir.create({ intermediates: true, idempotent: true })
      staging.moveSync(raw)
    }
  }
  for (const entry of home.list()) {
    const version = entry instanceof Directory ? versionOf(entry) : undefined
    if (version !== undefined && Number(version) < artifact.version) entry.delete()
  }
  return {
    directory: directoryUri(raw),
    entry: fileIn(raw, artifact.entry).uri,
    entryPath: artifact.entry,
    versionDirectory: versionDir.uri,
    files: artifact.files.map(({ path, type }) => ({ path, isHtml: HTML_TYPE.test(type) })),
  }
}

export async function themePage(page: StagedPage, theme: ArtifactTheme): Promise<ThemedPage> {
  if (!page.files.some((file) => file.isHtml)) return { directory: page.directory, entry: page.entry }
  const raw = new Directory(page.directory)
  const versionDir = new Directory(page.versionDirectory)
  const target = new Directory(versionDir, theme.scheme)
  const temp = new Directory(versionDir, `.theme-${theme.scheme}-${themeWrites++}`)
  if (temp.exists) temp.delete()
  temp.create({ intermediates: true })
  try {
    const written = await Promise.allSettled(
      page.files.map(async ({ path, isHtml }) => {
        const source = fileIn(raw, path)
        const destination = fileIn(temp, path)
        destination.parentDirectory.create({ intermediates: true, idempotent: true })
        if (isHtml) {
          const html = insertAtHeadStart(injectArtifactTheme(fitToPhone(await source.text()), theme), UTF8_META)
          await destination.write(html)
        } else {
          await source.copy(destination)
        }
      }),
    )
    const failed = written.find((result) => result.status === "rejected")
    if (failed !== undefined) throw failed.reason
    if (target.exists) target.delete()
    temp.moveSync(target)
  } catch (cause) {
    if (temp.exists) temp.delete()
    throw cause
  }
  return { directory: directoryUri(target), entry: fileIn(target, page.entryPath).uri }
}
