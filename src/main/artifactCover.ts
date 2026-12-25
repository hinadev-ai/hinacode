import { randomUUID } from "node:crypto"
import { ARTIFACT_HEADERS } from "@hinacode/artifacts"
import { type NativeImage, session } from "electron"
import type { ArtifactSnapshot } from "../shared/artifactShare.ts"
import { ARTIFACT_PROTOCOL, artifactUrl } from "../shared/channels.ts"
import { withArtifactPage } from "./artifactPage.ts"
import { isBlankBitmap } from "./blankBitmap.ts"
import { artifactRequest } from "./security.ts"

const COVER_SIZE = { width: 1200, height: 630 } as const
const COVER_TIMEOUT_MS = 3000
const JPEG_QUALITY = 80

const capturing = new Map<string, ArtifactSnapshot>()

const serveSnapshots = (request: Request) => {
  const target = artifactRequest(request.url)
  const file = capturing.get(target?.id ?? "")?.files.find(({ path }) => path === target?.path)
  if (file === undefined) return new Response(null, { status: 404, headers: ARTIFACT_HEADERS })
  return new Response(Buffer.from(file.base64, "base64"), {
    headers: { ...ARTIFACT_HEADERS, "content-type": file.type },
  })
}

let coverSession: Electron.Session | undefined

const openCoverSession = () => {
  if (coverSession !== undefined) return coverSession
  coverSession = session.fromPartition("share-cover")
  coverSession.setPermissionRequestHandler((_page, _permission, respond) => respond(false))
  coverSession.setPermissionCheckHandler(() => false)
  coverSession.on("will-download", (event) => event.preventDefault())
  coverSession.protocol.handle(ARTIFACT_PROTOCOL, serveSnapshots)
  return coverSession
}

const coverJpeg = (image: NativeImage) => {
  const cover = image.resize(COVER_SIZE)
  return isBlankBitmap(cover.toBitmap()) ? null : cover.toJPEG(JPEG_QUALITY).toString("base64")
}

export const captureCoverPage = async (snapshot: ArtifactSnapshot) => {
  const id = randomUUID()
  capturing.set(id, snapshot)
  try {
    return await withArtifactPage(
      {
        url: artifactUrl(id, snapshot.entry),
        size: COVER_SIZE,
        session: openCoverSession(),
        timeoutMs: COVER_TIMEOUT_MS,
        prepare: async ({ debugger: devtools }) => {
          devtools.attach("1.3")
          await devtools.sendCommand("Emulation.setScrollbarsHidden", { hidden: true })
          await devtools.sendCommand("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-color-scheme", value: "light" },
              { name: "prefers-reduced-motion", value: "reduce" },
            ],
          })
        },
      },
      async (page) => coverJpeg(await page.capturePage()),
    )
  } finally {
    capturing.delete(id)
  }
}
