import { Schema } from "effect"
import { DocumentOutline } from "./documentOutline.ts"

export const ArtifactFile = Schema.Struct({ path: Schema.String, type: Schema.String, size: Schema.Number })
export type ArtifactFile = typeof ArtifactFile.Type

export const ArtifactKind = Schema.Literals(["page", "document", "whiteboard", "sheet"])
export type ArtifactKind = typeof ArtifactKind.Type

export const Artifact = Schema.Struct({
  id: Schema.String,
  kind: Schema.optionalKey(ArtifactKind),
  title: Schema.String,
  entry: Schema.String,
  version: Schema.Number,
  revision: Schema.optionalKey(Schema.Number),
  files: Schema.Array(ArtifactFile),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
  environmentId: Schema.optionalKey(Schema.String),
})
export type Artifact = typeof Artifact.Type

export const SheetCellValue = Schema.Union([Schema.String, Schema.Number, Schema.Boolean])
export type SheetCellValue = typeof SheetCellValue.Type

export const SheetAlign = Schema.Literals(["left", "center", "right"])
export type SheetAlign = typeof SheetAlign.Type

export const SheetWrap = Schema.Literals(["overflow", "wrap", "clip"])
export type SheetWrap = typeof SheetWrap.Type

export const SheetCellFormat = Schema.Struct({
  bold: Schema.optionalKey(Schema.Boolean),
  italic: Schema.optionalKey(Schema.Boolean),
  underline: Schema.optionalKey(Schema.Boolean),
  strikethrough: Schema.optionalKey(Schema.Boolean),
  color: Schema.optionalKey(Schema.String),
  fill: Schema.optionalKey(Schema.String),
  align: Schema.optionalKey(SheetAlign),
  number: Schema.optionalKey(Schema.String),
  fontSize: Schema.optionalKey(Schema.Number),
  wrap: Schema.optionalKey(SheetWrap),
  border: Schema.optionalKey(Schema.Boolean),
})
export type SheetCellFormat = typeof SheetCellFormat.Type

export const SheetCell = Schema.Struct({
  input: SheetCellValue,
  value: Schema.optionalKey(Schema.NullOr(SheetCellValue)),
  format: Schema.optionalKey(SheetCellFormat),
})
export type SheetCell = typeof SheetCell.Type

export const SheetTab = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  frozenRows: Schema.optionalKey(Schema.Number),
  frozenColumns: Schema.optionalKey(Schema.Number),
  widths: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  heights: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  hiddenRows: Schema.optionalKey(Schema.Array(Schema.Number)),
  hiddenColumns: Schema.optionalKey(Schema.Array(Schema.Number)),
  cells: Schema.Record(Schema.String, SheetCell),
})
export type SheetTab = typeof SheetTab.Type

export const SheetWorkbook = Schema.Struct({
  tabs: Schema.Array(SheetTab).check(Schema.isMinLength(1)),
  activeTab: Schema.optionalKey(Schema.String),
})
export type SheetWorkbook = typeof SheetWorkbook.Type

export const SheetContent = Schema.Struct({
  version: Schema.Number,
  revision: Schema.Number,
  workbook: SheetWorkbook,
})
export type SheetContent = typeof SheetContent.Type

export const SheetSaveResult = Schema.Union([
  Schema.Struct({ type: Schema.Literal("saved"), version: Schema.Number, revision: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("conflict"),
    version: Schema.Number,
    revision: Schema.Number,
    workbook: SheetWorkbook,
  }),
])
export type SheetSaveResult = typeof SheetSaveResult.Type

export const ArtifactExportRequest = Schema.Union([
  Schema.Struct({
    format: Schema.Literals(["html", "pdf"]),
    id: Schema.String,
    entry: Schema.String,
    title: Schema.String,
    theme: Schema.String,
  }),
  Schema.Struct({
    format: Schema.Literals(["document-pdf", "document-markdown"]),
    title: Schema.String,
    theme: Schema.String,
    body: Schema.String,
  }),
  Schema.Struct({
    format: Schema.Literal("sheet-xlsx"),
    title: Schema.String,
    workbook: SheetWorkbook,
  }),
  Schema.Struct({
    format: Schema.Literal("sheet-csv"),
    title: Schema.String,
    workbook: SheetWorkbook,
    tabId: Schema.optionalKey(Schema.String),
  }),
])
export type ArtifactExportRequest = typeof ArtifactExportRequest.Type

export const isDocument = (artifact: Artifact) => artifact.kind === "document"

export const artifactKindOf = ({ kind }: Pick<Artifact, "kind">): ArtifactKind => kind ?? "page"

export const DocumentContent = Schema.Struct({
  version: Schema.Number,
  revision: Schema.Number,
  markdown: Schema.String,
})
export type DocumentContent = typeof DocumentContent.Type

export const DocumentSaveResult = Schema.Union([
  Schema.Struct({ type: Schema.Literal("saved"), version: Schema.Number, revision: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("conflict"),
    version: Schema.Number,
    revision: Schema.Number,
    markdown: Schema.String,
  }),
])
export type DocumentSaveResult = typeof DocumentSaveResult.Type

export const WhiteboardElement = Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
  Schema.Record(Schema.String, Schema.Unknown),
])
export type WhiteboardElement = typeof WhiteboardElement.Type

export const WhiteboardScene = Schema.Struct({
  elements: Schema.Array(WhiteboardElement),
  files: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
})
export type WhiteboardScene = typeof WhiteboardScene.Type

export const WhiteboardContent = Schema.Struct({
  version: Schema.Number,
  revision: Schema.Number,
  scene: WhiteboardScene,
})
export type WhiteboardContent = typeof WhiteboardContent.Type

export const WhiteboardSaveResult = Schema.Union([
  Schema.Struct({ type: Schema.Literal("saved"), version: Schema.Number, revision: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("conflict"),
    version: Schema.Number,
    revision: Schema.Number,
    scene: WhiteboardScene,
  }),
])
export type WhiteboardSaveResult = typeof WhiteboardSaveResult.Type

export const ArtifactRecord = Schema.Struct({
  collection: Schema.String,
  key: Schema.String,
  version: Schema.Number,
  value: Schema.Record(Schema.String, Schema.Unknown),
  updatedAt: Schema.String,
})
export type ArtifactRecord = typeof ArtifactRecord.Type

export const DataReadRequest = Schema.Struct({
  id: Schema.String,
  collection: Schema.optionalKey(Schema.String),
  key: Schema.optionalKey(Schema.String),
})
export type DataReadRequest = typeof DataReadRequest.Type

export const DataWriteRequest = Schema.Struct({
  id: Schema.String,
  collection: Schema.String,
  key: Schema.String,
  value: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  remove: Schema.optionalKey(Schema.Literal(true)),
  ifVersion: Schema.optionalKey(Schema.Number),
})
export type DataWriteRequest = typeof DataWriteRequest.Type

export const DataWriteResult = Schema.Union([
  Schema.Struct({ type: Schema.Literal("written"), record: ArtifactRecord }),
  Schema.Struct({ type: Schema.Literal("removed") }),
  Schema.Struct({ type: Schema.Literal("conflict"), current: Schema.NullOr(ArtifactRecord) }),
])
export type DataWriteResult = typeof DataWriteResult.Type

export const CommentAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("developer") }),
  Schema.Struct({ kind: Schema.Literal("agent"), threadId: Schema.optionalKey(Schema.String) }),
])
export type CommentAuthor = typeof CommentAuthor.Type

export const CommentMessage = Schema.Struct({
  id: Schema.String,
  author: CommentAuthor,
  body: Schema.String,
  createdAt: Schema.String,
  undelivered: Schema.optionalKey(Schema.Literal(true)),
})
export type CommentMessage = typeof CommentMessage.Type

export const CommentAnchor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("artifact") }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    quote: Schema.NonEmptyString,
    prefix: Schema.String,
    suffix: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("elements"), ids: Schema.Array(Schema.String).check(Schema.isMinLength(1)) }),
  Schema.Struct({
    kind: Schema.Literal("cells"),
    tab: Schema.NonEmptyString,
    range: Schema.NonEmptyString,
  }),
])
export type CommentAnchor = typeof CommentAnchor.Type

export const ArtifactComment = Schema.Struct({
  id: Schema.String,
  anchor: CommentAnchor,
  resolved: Schema.Boolean,
  messages: Schema.NonEmptyArray(CommentMessage),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type ArtifactComment = typeof ArtifactComment.Type

export const ArtifactFeedback = Schema.Struct({
  comments: Schema.Array(ArtifactComment),
})
export type ArtifactFeedback = typeof ArtifactFeedback.Type

export const waitingOnDeveloper = (comment: ArtifactComment) =>
  !comment.resolved && comment.messages.at(-1)?.author.kind === "agent"

export const WhiteboardPreviewBox = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("shape"),
    shape: Schema.Literals(["rectangle", "ellipse", "diamond", "frame"]),
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
    stroke: Schema.optionalKey(Schema.String),
    fill: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("line"),
    x1: Schema.Number,
    y1: Schema.Number,
    x2: Schema.Number,
    y2: Schema.Number,
    arrow: Schema.Boolean,
    stroke: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
  }),
])
export type WhiteboardPreviewBox = typeof WhiteboardPreviewBox.Type

export const SheetPreviewTab = Schema.Struct({
  name: Schema.String,
  rows: Schema.Number,
  columns: Schema.Number,
})
export type SheetPreviewTab = typeof SheetPreviewTab.Type

export const ArtifactPreview = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    dataUrl: Schema.NullOr(Schema.String),
    summary: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("document"),
    outline: DocumentOutline,
  }),
  Schema.Struct({
    kind: Schema.Literal("whiteboard"),
    boxes: Schema.Array(WhiteboardPreviewBox),
    elementCount: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("sheet"),
    tabs: Schema.Array(SheetPreviewTab),
    sample: Schema.Array(Schema.Array(Schema.String)),
  }),
])
export type ArtifactPreview = typeof ArtifactPreview.Type
