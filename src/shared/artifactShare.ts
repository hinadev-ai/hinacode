import { Schema } from "effect"

export const SnapshotFile = Schema.Struct({ path: Schema.String, type: Schema.String, base64: Schema.String })
export type SnapshotFile = typeof SnapshotFile.Type

export const ArtifactSnapshot = Schema.Struct({
  title: Schema.String,
  entry: Schema.String,
  files: Schema.Array(SnapshotFile).check(Schema.isMinLength(1)),
})
export type ArtifactSnapshot = typeof ArtifactSnapshot.Type

export type SharedSnapshot = ArtifactSnapshot & { readonly cover?: string }

export const withEntry = (snapshot: ArtifactSnapshot, entry: SnapshotFile | undefined): ArtifactSnapshot =>
  entry === undefined
    ? snapshot
    : { ...snapshot, files: snapshot.files.map((file) => (file.path === snapshot.entry ? entry : file)) }

export const ShareLink = Schema.Struct({ url: Schema.String, updatedAt: Schema.String })
export type ShareLink = typeof ShareLink.Type
