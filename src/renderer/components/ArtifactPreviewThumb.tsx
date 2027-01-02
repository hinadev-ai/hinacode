import { FlowIcon, TableIcon } from "@hinacode/icons"
import type { ArtifactKind, ArtifactPreview, WhiteboardPreviewBox } from "../../shared/artifact.ts"
import type { OutlineBlock } from "../../shared/documentOutline.ts"
import {
  linePath,
  THUMBNAIL_HEIGHT,
  THUMBNAIL_WIDTH,
  type ThumbnailInk,
  type ThumbnailMark,
  thumbnailMarks,
} from "../../shared/documentThumbnail.ts"
import { cn } from "../lib/utils.ts"

const inkColor = {
  ink: "currentColor",
  chart: "var(--graph-lane-1)",
  note: "var(--graph-lane-1)",
  tip: "var(--graph-lane-2)",
  important: "var(--callout-important)",
  warning: "var(--attention)",
  caution: "var(--destructive)",
} satisfies Record<ThumbnailInk, string>

function ThumbnailMarkView({ mark }: { mark: ThumbnailMark }) {
  const color = inkColor[mark.ink]
  switch (mark.kind) {
    case "rect":
      return (
        <rect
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
        <rect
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
      return <circle cx={mark.cx} cy={mark.cy} r={mark.r} fill={color} fillOpacity={mark.opacity} />
    case "line":
      return (
        <path
          d={linePath(mark)}
          fill="none"
          stroke={color}
          strokeOpacity={mark.opacity}
          strokeWidth={mark.strokeWidth}
        />
      )
  }
}

function LandscapePageWireframe() {
  return (
    <svg aria-hidden viewBox="0 0 160 100" className="size-full text-foreground">
      <rect x="10" y="10" width="32" height="5" rx="2.5" fill="currentColor" fillOpacity="0.45" />
      <rect x="104" y="11" width="14" height="3" rx="1.5" fill="currentColor" fillOpacity="0.2" />
      <rect x="122" y="11" width="14" height="3" rx="1.5" fill="currentColor" fillOpacity="0.2" />
      <rect x="140" y="11" width="10" height="3" rx="1.5" fill="currentColor" fillOpacity="0.2" />
      <rect x="10" y="24" width="76" height="6" rx="3" fill="currentColor" fillOpacity="0.65" />
      <rect x="10" y="34" width="104" height="3" rx="1.5" fill="currentColor" fillOpacity="0.2" />
      <rect x="10" y="46" width="66" height="22" rx="4" fill="currentColor" fillOpacity="0.08" />
      <rect x="84" y="46" width="66" height="22" rx="4" fill="currentColor" fillOpacity="0.08" />
      <rect x="18" y="55" width="24" height="6" rx="2" fill="var(--working)" fillOpacity="0.65" />
      <rect x="92" y="55" width="28" height="6" rx="2" fill="var(--graph-lane-1)" fillOpacity="0.65" />
      <rect x="10" y="76" width="140" height="14" rx="4" fill="currentColor" fillOpacity="0.06" />
    </svg>
  )
}

function WhiteboardShapeView({ box }: { box: Extract<WhiteboardPreviewBox, { kind: "shape" }> }) {
  const stroke = box.stroke ?? "currentColor"
  const strokeOpacity = box.stroke === undefined ? 0.55 : 0.85
  const fill = box.fill ?? (box.shape === "frame" ? "none" : "currentColor")
  const fillOpacity = box.shape === "frame" ? 0 : box.fill === undefined ? 0.08 : 0.22
  if (box.shape === "ellipse") {
    return (
      <ellipse
        cx={box.x + box.width / 2}
        cy={box.y + box.height / 2}
        rx={box.width / 2}
        ry={box.height / 2}
        fill={fill}
        fillOpacity={fillOpacity}
        stroke={stroke}
        strokeOpacity={strokeOpacity}
        strokeWidth={1.1}
      />
    )
  }
  if (box.shape === "diamond") {
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    const points = `${cx},${box.y} ${box.x + box.width},${cy} ${cx},${box.y + box.height} ${box.x},${cy}`
    return (
      <polygon
        points={points}
        fill={fill}
        fillOpacity={fillOpacity}
        stroke={stroke}
        strokeOpacity={strokeOpacity}
        strokeWidth={1.1}
        strokeLinejoin="round"
      />
    )
  }
  return (
    <rect
      x={box.x}
      y={box.y}
      width={box.width}
      height={box.height}
      rx={box.shape === "frame" ? 2.5 : 2}
      fill={fill}
      fillOpacity={fillOpacity}
      stroke={stroke}
      strokeOpacity={box.shape === "frame" ? 0.3 : strokeOpacity}
      strokeWidth={box.shape === "frame" ? 0.8 : 1.1}
      strokeDasharray={box.shape === "frame" ? "2.2 1.8" : undefined}
    />
  )
}

function WhiteboardLineView({ box }: { box: Extract<WhiteboardPreviewBox, { kind: "line" }> }) {
  const stroke = box.stroke ?? "currentColor"
  const angle = Math.atan2(box.y2 - box.y1, box.x2 - box.x1)
  const head = 2.6
  const ax = box.x2 - head * Math.cos(angle - Math.PI / 6)
  const ay = box.y2 - head * Math.sin(angle - Math.PI / 6)
  const bx = box.x2 - head * Math.cos(angle + Math.PI / 6)
  const by = box.y2 - head * Math.sin(angle + Math.PI / 6)
  return (
    <g stroke={stroke} strokeOpacity={box.stroke === undefined ? 0.45 : 0.8} strokeWidth={1}>
      <line x1={box.x1} y1={box.y1} x2={box.x2} y2={box.y2} strokeLinecap="round" />
      {box.arrow && <path d={`M${ax} ${ay}L${box.x2} ${box.y2}L${bx} ${by}`} fill="none" strokeLinecap="round" />}
    </g>
  )
}

function WhiteboardBoxView({ box }: { box: WhiteboardPreviewBox }) {
  switch (box.kind) {
    case "shape":
      return <WhiteboardShapeView box={box} />
    case "line":
      return <WhiteboardLineView box={box} />
    case "text":
      return (
        <rect
          x={box.x}
          y={box.y}
          width={box.width}
          height={Math.max(1.8, box.height)}
          rx={1}
          fill="currentColor"
          fillOpacity={0.35}
        />
      )
  }
}

function WhiteboardMiniCanvas({ boxes, compact }: { boxes: ReadonlyArray<WhiteboardPreviewBox>; compact: boolean }) {
  if (boxes.length === 0) {
    return (
      <span className="flex size-full items-center justify-center text-muted-foreground">
        <FlowIcon aria-hidden className={compact ? "size-5" : "size-6"} />
      </span>
    )
  }
  return (
    <svg aria-hidden viewBox="0 0 100 62.5" className="size-full text-foreground">
      {boxes.map((box, index) => (
        <WhiteboardBoxView key={index} box={box} />
      ))}
    </svg>
  )
}

function SheetMiniGrid({ sample, compact }: { sample: ReadonlyArray<ReadonlyArray<string>>; compact: boolean }) {
  if (sample.length === 0) {
    return (
      <span className="flex size-full items-center justify-center text-muted-foreground">
        <TableIcon aria-hidden className={compact ? "size-5" : "size-6"} />
      </span>
    )
  }
  const rows = Math.min(5, Math.max(3, sample.length))
  const cols = Math.min(4, Math.max(3, sample[0]?.length ?? 3))
  const width = 100
  const height = 62.5
  const padX = 6
  const padY = 6
  const colW = (width - padX * 2) / cols
  const rowH = (height - padY * 2) / rows
  return (
    <svg aria-hidden viewBox={`0 0 ${width} ${height}`} className="size-full text-foreground">
      <rect x={padX} y={padY} width={width - padX * 2} height={rowH} rx="1.5" fill="currentColor" fillOpacity="0.12" />
      <rect
        x={padX}
        y={padY}
        width={width - padX * 2}
        height={height - padY * 2}
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.18"
        strokeWidth="0.8"
      />
      {Array.from({ length: rows - 1 }, (_, index) => {
        const y = padY + (index + 1) * rowH
        return (
          <line
            key={`r-${index}`}
            x1={padX}
            y1={y}
            x2={width - padX}
            y2={y}
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeWidth="0.6"
          />
        )
      })}
      {Array.from({ length: cols - 1 }, (_, index) => {
        const x = padX + (index + 1) * colW
        return (
          <line
            key={`c-${index}`}
            x1={x}
            y1={padY}
            x2={x}
            y2={height - padY}
            stroke="currentColor"
            strokeOpacity="0.12"
            strokeWidth="0.6"
          />
        )
      })}
      {sample.slice(0, rows).map((line, rIndex) =>
        line.slice(0, cols).map((value, cIndex) => {
          if (value === "") return null
          const barWidth = Math.min(colW - 5, Math.max(5, value.length * 1.6))
          const isNum = /^[$€£¥+-]?\d/.test(value)
          const x = isNum ? padX + (cIndex + 1) * colW - 2.5 - barWidth : padX + cIndex * colW + 2.5
          return (
            <rect
              key={`${rIndex}-${cIndex}`}
              x={x}
              y={padY + rIndex * rowH + rowH / 2 - 1.2}
              width={barWidth}
              height={2.4}
              rx={1}
              fill={rIndex === 0 ? "currentColor" : isNum ? "var(--graph-lane-2)" : "currentColor"}
              fillOpacity={rIndex === 0 ? 0.55 : isNum ? 0.65 : 0.3}
            />
          )
        }),
      )}
    </svg>
  )
}

const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif)(?:;charset=utf-8)?;base64,[a-z0-9+/=\s]+$/i

const safeImageDataUrl = (url: string | null) => (url !== null && SAFE_IMAGE_DATA_URL.test(url) ? url : null)

function CompactArtifactThumb({
  kind,
  pageImage,
  blocks,
  boxes,
  sheetSample,
  loading,
}: {
  kind: ArtifactKind
  pageImage: string | null
  blocks: ReadonlyArray<OutlineBlock> | null
  boxes: ReadonlyArray<WhiteboardPreviewBox>
  sheetSample: ReadonlyArray<ReadonlyArray<string>>
  loading: boolean
}) {
  if (kind === "document") {
    return (
      <span
        className={cn(
          "relative block h-18.5 w-14 shrink-0 overflow-clip rounded-md bg-background text-foreground shadow-xs ring-1 ring-foreground/10 transition-[translate,box-shadow] duration-150 ease-out group-hover/card:shadow-md motion-safe:group-hover/card:-translate-y-0.5 dark:bg-foreground/8",
          loading && "surface-shimmer",
        )}
      >
        <svg aria-hidden viewBox={`0 0 ${THUMBNAIL_WIDTH} ${THUMBNAIL_HEIGHT}`} className="size-full">
          {thumbnailMarks(blocks).map((mark, index) => (
            <ThumbnailMarkView key={index} mark={mark} />
          ))}
        </svg>
      </span>
    )
  }

  return (
    <span
      className={cn(
        "relative block h-15 w-24 shrink-0 overflow-clip rounded-md bg-background text-foreground shadow-xs ring-1 ring-foreground/10 transition-[translate,box-shadow] duration-150 ease-out group-hover/card:shadow-md motion-safe:group-hover/card:-translate-y-0.5 dark:bg-foreground/8",
        loading && "surface-shimmer",
      )}
    >
      {kind === "whiteboard" ? (
        <WhiteboardMiniCanvas boxes={boxes} compact />
      ) : kind === "sheet" ? (
        <SheetMiniGrid sample={sheetSample} compact />
      ) : pageImage !== null ? (
        <img src={pageImage} alt="" className="size-full animate-fade-in object-cover object-top" draggable={false} />
      ) : (
        <LandscapePageWireframe />
      )}
    </span>
  )
}

function CardArtifactThumb({
  kind,
  pageImage,
  blocks,
  boxes,
  sheetSample,
  loading,
}: {
  kind: ArtifactKind
  pageImage: string | null
  blocks: ReadonlyArray<OutlineBlock> | null
  boxes: ReadonlyArray<WhiteboardPreviewBox>
  sheetSample: ReadonlyArray<ReadonlyArray<string>>
  loading: boolean
}) {
  return (
    <span
      className={cn(
        "relative block aspect-16/10 w-full overflow-clip rounded-lg bg-muted/50 text-foreground ring-1 ring-foreground/10 dark:bg-foreground/6",
        loading && "surface-shimmer",
      )}
    >
      {kind === "page" ? (
        pageImage !== null ? (
          <img
            src={pageImage}
            alt=""
            className="size-full animate-fade-in object-cover object-top transition-transform duration-200 ease-out motion-safe:group-hover/card:scale-[1.02]"
            draggable={false}
          />
        ) : (
          <span className="block size-full bg-background/80 p-1">
            <LandscapePageWireframe />
          </span>
        )
      ) : kind === "document" ? (
        <span className="flex size-full items-start justify-center px-5 pt-3">
          <span className="block h-full w-28 overflow-clip rounded-t-md bg-background shadow-xs ring-1 ring-foreground/10 transition-transform duration-200 ease-out motion-safe:group-hover/card:-translate-y-0.5 dark:bg-foreground/8">
            <svg aria-hidden viewBox={`0 0 ${THUMBNAIL_WIDTH} ${THUMBNAIL_HEIGHT}`} className="w-full">
              {thumbnailMarks(blocks).map((mark, index) => (
                <ThumbnailMarkView key={index} mark={mark} />
              ))}
            </svg>
          </span>
        </span>
      ) : kind === "sheet" ? (
        <span className="block size-full bg-background/70">
          <SheetMiniGrid sample={sheetSample} compact={false} />
        </span>
      ) : (
        <span className="block size-full bg-background/70">
          <WhiteboardMiniCanvas boxes={boxes} compact={false} />
        </span>
      )}
    </span>
  )
}

export function ArtifactPreviewThumb({
  kind,
  variant,
  preview,
  blocks,
  whiteboardBoxes,
  loading = false,
}: {
  kind: ArtifactKind
  variant: "compact" | "card"
  preview?: ArtifactPreview | null
  blocks?: ReadonlyArray<OutlineBlock> | null
  whiteboardBoxes?: ReadonlyArray<WhiteboardPreviewBox>
  loading?: boolean
}) {
  const pageImage = safeImageDataUrl(preview?.kind === "page" ? preview.dataUrl : null)
  const resolvedBlocks = preview?.kind === "document" ? preview.outline.blocks : (blocks ?? null)
  const resolvedBoxes = preview?.kind === "whiteboard" ? preview.boxes : (whiteboardBoxes ?? [])
  const resolvedSample = preview?.kind === "sheet" ? preview.sample : []

  if (variant === "compact") {
    return (
      <CompactArtifactThumb
        kind={kind}
        pageImage={pageImage}
        blocks={resolvedBlocks}
        boxes={resolvedBoxes}
        sheetSample={resolvedSample}
        loading={loading}
      />
    )
  }

  return (
    <CardArtifactThumb
      kind={kind}
      pageImage={pageImage}
      blocks={resolvedBlocks}
      boxes={resolvedBoxes}
      sheetSample={resolvedSample}
      loading={loading}
    />
  )
}
