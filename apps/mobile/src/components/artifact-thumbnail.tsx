import type { ArtifactKind, ArtifactPreview, WhiteboardPreviewBox } from "@shared/artifact.ts"
import type { OutlineBlock } from "@shared/documentOutline.ts"
import {
  linePath,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  type ThumbnailInk,
  type ThumbnailMark,
  thumbnailMarks,
} from "@shared/documentThumbnail.ts"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { Effect } from "effect"
import { Image, StyleSheet, View } from "react-native"
import Svg, { Circle, Ellipse, Line, Path, Polygon, Rect } from "react-native-svg"
import { Icon } from "@/components/icon"
import { CalloutColors, radius } from "@/constants/theme"
import { useScheme, useTheme } from "@/hooks/use-theme"
import { artifactKinds } from "@/lib/artifact-kinds"
import { request } from "@/lib/connection"
import { beforeFirstHandshake, familyOf } from "@/lib/remote"

type Published = { readonly id: string; readonly version: number; readonly server: string | undefined }

const previewAtom = familyOf((server: string | null, id: string, _version: number, scheme: "light" | "dark") =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    return request("artifacts.preview", { id, scheme }, server === null ? undefined : { server })
  }).pipe(Atom.setIdleTTL("5 minutes")),
)

export function PublishedThumbnail({
  kind,
  artifact,
  landscape,
}: {
  kind: ArtifactKind
  artifact: Published
  landscape?: boolean
}) {
  const result = useAtomValue(previewAtom(artifact.server ?? null, artifact.id, artifact.version, useScheme()))
  const preview = AsyncResult.getOrElse(result, () => null)
  return <ArtifactThumbnail kind={kind} preview={preview} loading={AsyncResult.isInitial(result)} landscape={landscape} />
}

export function ArtifactThumbnail({
  kind,
  preview = null,
  blocks = null,
  loading = false,
  landscape = false,
}: {
  kind: ArtifactKind
  preview?: ArtifactPreview | null
  blocks?: readonly OutlineBlock[] | null
  loading?: boolean
  landscape?: boolean
}) {
  const theme = useTheme()
  const paper = useScheme() === "dark" ? theme.surfaceStrong : theme.background
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[
        landscape || kind !== "document" ? styles.landscape : styles.page,
        kind !== "document" && styles.centered,
        { backgroundColor: paper, borderColor: theme.border },
      ]}
    >
      {kind === "document" ? (
        <DocumentPage blocks={preview?.kind === "document" ? preview.outline.blocks : blocks} />
      ) : preview?.kind === "page" && preview.dataUrl?.startsWith("data:image/") ? (
        <Image source={{ uri: preview.dataUrl }} accessibilityIgnoresInvertColors style={styles.image} />
      ) : preview?.kind === "whiteboard" && preview.boxes.length > 0 ? (
        <Svg width="100%" height="100%" viewBox="0 0 100 62.5">
          {preview.boxes.map((box, index) => (
            <Box key={index} box={box} color={theme.text} />
          ))}
        </Svg>
      ) : preview?.kind === "sheet" && preview.sample.length > 0 ? (
        <Svg width="100%" height="100%" viewBox="0 0 100 62.5">
          <Rect x={6} y={6} width={88} height={10} rx={1.5} fill={theme.text} fillOpacity={0.12} />
          <Rect x={6} y={6} width={88} height={50.5} rx={2} fill="none" stroke={theme.text} strokeOpacity={0.18} strokeWidth={0.8} />
          {preview.sample.slice(0, 5).map((row, rowIndex) =>
            row.slice(0, 4).map((value, colIndex) =>
              value === "" ? null : (
                <Rect
                  key={`${rowIndex}-${colIndex}`}
                  x={8 + colIndex * 22}
                  y={9.5 + rowIndex * 10}
                  width={Math.min(18, Math.max(5, value.length * 1.5))}
                  height={2.4}
                  rx={1}
                  fill={theme.text}
                  fillOpacity={rowIndex === 0 ? 0.55 : 0.3}
                />
              ),
            ),
          )}
        </Svg>
      ) : (
        !loading && <Icon name={artifactKinds[kind].icon} size={20} color={theme.textMuted} />
      )}
    </View>
  )
}

function Box({ box, color }: { box: WhiteboardPreviewBox; color: string }) {
  if (box.kind === "text")
    return (
      <Rect x={box.x} y={box.y} width={box.width} height={Math.max(1.8, box.height)} rx={1} fill={color} fillOpacity={0.35} />
    )
  if (box.kind === "line") {
    const angle = Math.atan2(box.y2 - box.y1, box.x2 - box.x1)
    const barb = (turn: number) => `${box.x2 - 2.6 * Math.cos(angle + turn)} ${box.y2 - 2.6 * Math.sin(angle + turn)}`
    const ink = { stroke: box.stroke ?? color, strokeOpacity: box.stroke === undefined ? 0.45 : 0.8, strokeWidth: 1 }
    return (
      <>
        <Line x1={box.x1} y1={box.y1} x2={box.x2} y2={box.y2} strokeLinecap="round" {...ink} />
        {box.arrow && (
          <Path d={`M${barb(-Math.PI / 6)}L${box.x2} ${box.y2}L${barb(Math.PI / 6)}`} fill="none" {...ink} />
        )}
      </>
    )
  }
  const { x, y, width, height } = box
  const frame = box.shape === "frame"
  const ink = {
    fill: frame ? "none" : (box.fill ?? color),
    fillOpacity: box.fill === undefined ? 0.08 : 0.22,
    stroke: box.stroke ?? color,
    strokeOpacity: frame ? 0.3 : box.stroke === undefined ? 0.55 : 0.85,
    strokeWidth: frame ? 0.8 : 1.1,
  }
  if (box.shape === "ellipse")
    return <Ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} {...ink} />
  if (box.shape === "diamond")
    return (
      <Polygon
        points={`${x + width / 2},${y} ${x + width},${y + height / 2} ${x + width / 2},${y + height} ${x},${y + height / 2}`}
        {...ink}
      />
    )
  return <Rect x={x} y={y} width={width} height={height} rx={2} strokeDasharray={frame ? "2.2 1.8" : undefined} {...ink} />
}

function DocumentPage({ blocks }: { blocks: readonly OutlineBlock[] | null }) {
  const theme = useTheme()
  const tones = CalloutColors[useScheme()]
  const inks: Record<ThumbnailInk, string> = {
    ink: theme.text,
    chart: tones.note.ink,
    note: tones.note.ink,
    tip: tones.tip.ink,
    important: tones.important.ink,
    warning: tones.warning.ink,
    caution: tones.caution.ink,
  }
  return (
    <Svg width={THUMBNAIL_WIDTH} height={THUMBNAIL_HEIGHT} viewBox={`0 0 ${THUMBNAIL_WIDTH} ${THUMBNAIL_HEIGHT}`}>
      {thumbnailMarks(blocks).map((mark, index) => (
        <Mark key={index} mark={mark} color={inks[mark.ink]} />
      ))}
    </Svg>
  )
}

function Mark({ mark, color }: { mark: ThumbnailMark; color: string }) {
  switch (mark.kind) {
    case "rect":
      return (
        <Rect
          x={mark.x}
          y={mark.y}
          width={mark.width}
          height={mark.height}
          rx={mark.radius}
          fill={color}
          fillOpacity={mark.opacity}
        />
      )
    case "outline":
      return (
        <Rect
          x={mark.x}
          y={mark.y}
          width={mark.width}
          height={mark.height}
          rx={mark.radius}
          fill="none"
          stroke={color}
          strokeOpacity={mark.opacity}
          strokeWidth={mark.strokeWidth}
        />
      )
    case "dot":
      return <Circle cx={mark.cx} cy={mark.cy} r={mark.r} fill={color} fillOpacity={mark.opacity} />
    case "line":
      return (
        <Path
          d={linePath(mark)}
          fill="none"
          stroke={color}
          strokeOpacity={mark.opacity}
          strokeWidth={mark.strokeWidth}
        />
      )
  }
}

const frame = { alignItems: "center", overflow: "hidden", borderRadius: radius.sm } as const

const styles = StyleSheet.create({
  page: { ...frame, width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT },
  landscape: { ...frame, width: 88, height: 55, borderWidth: StyleSheet.hairlineWidth },
  centered: { justifyContent: "center" },
  image: { width: "100%", height: "100%" },
})
