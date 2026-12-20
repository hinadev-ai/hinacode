import { randomUUID } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { app, shell } from "electron"
import type { ArtifactSnapshot } from "../shared/artifactShare.ts"

const inside = (root: string, path: string) => {
  const target = resolve(root, path)
  const fromRoot = relative(root, target)
  if (fromRoot === "" || fromRoot.startsWith("..") || resolve(root, fromRoot) !== target)
    throw new Error(`The artifact file "${path}" is outside the artifact.`)
  return target
}

export const openArtifactSnapshot = async (snapshot: ArtifactSnapshot) => {
  const root = join(app.getPath("temp"), "hinacode-artifacts", randomUUID())
  for (const file of snapshot.files) {
    const target = inside(root, file.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, Buffer.from(file.base64, "base64"))
  }
  const failure = await shell.openPath(inside(root, snapshot.entry))
  if (failure !== "") throw new Error(failure)
}
