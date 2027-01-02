import {
  RiAlignCenter,
  RiAlignItemBottomLine,
  RiAlignItemHorizontalCenterLine,
  RiAlignItemLeftLine,
  RiAlignItemRightLine,
  RiAlignItemTopLine,
  RiAlignItemVerticalCenterLine,
  RiAlignLeft,
  RiAlignRight,
  RiBringForward,
  RiBringToFront,
  RiDeleteBinLine,
  RiFileCopyLine,
  RiGroupLine,
  RiLockLine,
  RiLockUnlockLine,
  RiSendBackward,
  RiSendToBack,
} from "react-icons/ri"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip.tsx"
import type { AlignMode, DistributeAxis, LayerDirection } from "./engine/geometry.ts"
import {
  type Arrowhead,
  baseArrowhead,
  type ArrowRouting,
  type BoardElement,
  type ElementStyleDefaults,
  FILL_PALETTE,
  type FillStyle,
  FONT_HAND,
  FONT_MONO,
  FONT_SANS,
  FONT_SIZES,
  STROKE_PALETTE,
  type StrokeStyle,
  type TextAlign,
  type ToolType,
} from "./engine/types.ts"

const ARROWHEAD_OPTIONS: readonly { readonly value: Arrowhead | null; readonly label: () => string }[] = [
  { value: null, label: () => m.whiteboard_style_arrowhead_none() },
  { value: "arrow", label: () => m.whiteboard_style_arrowhead_arrow() },
  { value: "triangle", label: () => m.whiteboard_style_arrowhead_triangle() },
  { value: "bar", label: () => m.whiteboard_style_arrowhead_bar() },
  { value: "dot", label: () => m.whiteboard_style_arrowhead_dot() },
  { value: "diamond", label: () => m.whiteboard_style_arrowhead_diamond() },
]

const Section = ({ label, children }: { readonly label: string; readonly children: React.ReactNode }) => (
  <div className="flex flex-col gap-1.5">
    <span className="text-2xs font-medium text-muted-foreground">{label}</span>
    {children}
  </div>
)

const ToggleChip = ({
  active,
  label,
  onClick,
  children,
}: {
  readonly active: boolean
  readonly label: string
  readonly onClick: () => void
  readonly children: React.ReactNode
}) => (
  <Tooltip>
    <TooltipTrigger
      render={
        <Button
          variant="outline"
          size="xs"
          aria-label={label}
          aria-pressed={active}
          className={cn(
            "h-7 min-w-7 flex-1 px-1.5",
            active && "border-primary/40 bg-primary/15 text-primary hover:bg-primary/20",
          )}
          action={onClick}
        >
          {children}
        </Button>
      }
    />
    <TooltipContent side="top">{label}</TooltipContent>
  </Tooltip>
)

const FillIcon = ({ variant }: { readonly variant: FillStyle }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" className="size-3.5" aria-hidden>
    <rect
      x="2.5"
      y="2.5"
      width="11"
      height="11"
      rx="2"
      fill={variant === "solid" ? "currentColor" : "none"}
      fillOpacity={variant === "solid" ? 0.25 : 0}
    />
    {variant === "hachure" && <path d="M4 11L11 4M6 13L13 6M3 7L7 3" />}
    {variant === "cross-hatch" && <path d="M4 11L11 4M6 13L13 6M4 5L11 12M6 3L13 10" />}
  </svg>
)

const StrokeStyleIcon = ({ variant }: { readonly variant: StrokeStyle }) => (
  <svg viewBox="0 0 20 12" fill="none" stroke="currentColor" strokeWidth="2" className="h-3 w-4" aria-hidden>
    <line
      x1="2"
      y1="6"
      x2="18"
      y2="6"
      strokeLinecap="round"
      strokeDasharray={variant === "dashed" ? "4 3" : variant === "dotted" ? "1.5 3.5" : undefined}
    />
  </svg>
)

const RoughnessIcon = ({ level }: { readonly level: number }) => (
  <svg viewBox="0 0 20 12" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-3 w-4" aria-hidden>
    {level === 0 && <path d="M2 6H18" strokeLinecap="round" />}
    {level === 1 && <path d="M2 6.5C5 4.8 9 7.2 12 5.6C14.5 4.6 16.5 6.8 18 6" strokeLinecap="round" />}
    {level === 2 && <path d="M2 7C4.5 3.2 7.5 9.2 10 4.5C12.5 8.8 15.5 3.5 18 6.5" strokeLinecap="round" />}
  </svg>
)

const RoutingIcon = ({ routing }: { readonly routing: ArrowRouting }) => (
  <svg viewBox="0 0 20 12" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3 w-4" aria-hidden>
    {routing === "straight" && <path d="M2 9L18 3" strokeLinecap="round" />}
    {routing === "curved" && <path d="M2 9Q10 1 18 9" strokeLinecap="round" />}
    {routing === "elbow" && <path d="M2 9H10V3H18" strokeLinecap="round" strokeLinejoin="round" />}
  </svg>
)

const DistributeHIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className="size-3.5" aria-hidden>
    <line x1="2.5" y1="2.5" x2="2.5" y2="13.5" strokeLinecap="round" />
    <line x1="13.5" y1="2.5" x2="13.5" y2="13.5" strokeLinecap="round" />
    <rect x="6.5" y="4.5" width="3" height="7" rx="0.75" />
  </svg>
)

const DistributeVIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className="size-3.5" aria-hidden>
    <line x1="2.5" y1="2.5" x2="13.5" y2="2.5" strokeLinecap="round" />
    <line x1="2.5" y1="13.5" x2="13.5" y2="13.5" strokeLinecap="round" />
    <rect x="4.5" y="6.5" width="7" height="3" rx="0.75" />
  </svg>
)

const ColorRow = ({
  palette,
  current,
  onChange,
  includeTransparent,
}: {
  readonly palette: readonly string[]
  readonly current: string
  readonly onChange: (color: string) => void
  readonly includeTransparent?: boolean
}) => (
  <div className="flex flex-wrap items-center gap-1">
    {palette.map((color) => {
      const active = current.toLowerCase() === color.toLowerCase()
      const isTransparent = color === "transparent"
      return (
        <button
          key={color}
          type="button"
          aria-label={isTransparent ? m.whiteboard_transparent() : color}
          aria-pressed={active}
          onClick={() => onChange(color)}
          className={cn(
            "relative size-5 rounded-md border transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring",
            active ? "border-primary ring-2 ring-primary/35" : "border-border",
          )}
          style={
            isTransparent
              ? {
                  backgroundImage:
                    "linear-gradient(45deg, var(--muted) 25%, transparent 25%, transparent 75%, var(--muted) 75%), linear-gradient(45deg, var(--muted) 25%, transparent 25%, transparent 75%, var(--muted) 75%)",
                  backgroundSize: "6px 6px",
                  backgroundPosition: "0 0, 3px 3px",
                }
              : { backgroundColor: color }
          }
        />
      )
    })}
    <label
      aria-label={m.whiteboard_custom_color()}
      className="relative flex size-5 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-border transition-transform hover:scale-105"
      style={{
        backgroundImage: "conic-gradient(from 0deg, #ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)",
      }}
    >
      <span
        className="size-2.5 rounded-xs border border-background/80"
        style={{
          backgroundColor: !includeTransparent || current !== "transparent" ? current : "transparent",
        }}
      />
      <input
        type="color"
        aria-label={m.whiteboard_custom_color()}
        value={current.startsWith("#") && current.length === 7 ? current : "#1e1e1e"}
        onChange={(event) => onChange(event.target.value)}
        className="absolute inset-0 cursor-pointer opacity-0"
      />
    </label>
  </div>
)

export function WhiteboardStylePanel({
  activeTool,
  selected,
  allElements,
  defaults,
  onUpdateStyle,
  onReorder,
  onAlign,
  onDistribute,
  onGroup,
  onUngroup,
  onToggleLock,
  onDuplicate,
  onDelete,
}: {
  readonly activeTool: ToolType
  readonly selected: readonly BoardElement[]
  readonly allElements: readonly BoardElement[]
  readonly defaults: ElementStyleDefaults
  readonly onUpdateStyle: (patch: Partial<ElementStyleDefaults>) => void
  readonly onReorder: (dir: LayerDirection) => void
  readonly onAlign: (mode: AlignMode) => void
  readonly onDistribute: (axis: DistributeAxis) => void
  readonly onGroup: () => void
  readonly onUngroup: () => void
  readonly onToggleLock: () => void
  readonly onDuplicate: () => void
  readonly onDelete: () => void
}) {
  const primary = selected[0]
  const boundText =
    primary !== undefined && primary.type !== "text"
      ? allElements.find((el) => !el.isDeleted && el.type === "text" && el.containerId === primary.id)
      : undefined
  const textTarget = primary?.type === "text" ? primary : boundText?.type === "text" ? boundText : undefined

  const strokeColor = primary?.strokeColor ?? defaults.strokeColor
  const backgroundColor = primary?.backgroundColor ?? defaults.backgroundColor
  const fillStyle = primary?.fillStyle ?? defaults.fillStyle
  const strokeWidth = primary?.strokeWidth ?? defaults.strokeWidth
  const strokeStyle = primary?.strokeStyle ?? defaults.strokeStyle
  const roughness = primary?.roughness ?? defaults.roughness
  const opacity = primary?.opacity ?? defaults.opacity
  const rounded = primary ? primary.roundness !== null : defaults.rounded
  const fontFamily = textTarget?.fontFamily ?? defaults.fontFamily
  const fontSize = textTarget?.fontSize ?? defaults.fontSize
  const textAlign = textTarget?.textAlign ?? defaults.textAlign
  const startArrowhead = primary?.type === "arrow" ? primary.startArrowhead : defaults.startArrowhead
  const endArrowhead = primary?.type === "arrow" ? primary.endArrowhead : defaults.endArrowhead
  const arrowRouting: ArrowRouting =
    primary?.type === "arrow"
      ? primary.elbowed
        ? "elbow"
        : primary.roundness !== null
          ? "curved"
          : "straight"
      : defaults.arrowRouting

  const showFill =
    activeTool === "rectangle" ||
    activeTool === "diamond" ||
    activeTool === "ellipse" ||
    selected.some((el) => el.type === "rectangle" || el.type === "diamond" || el.type === "ellipse")

  const showEdges =
    activeTool === "rectangle" ||
    activeTool === "diamond" ||
    selected.some((el) => el.type === "rectangle" || el.type === "diamond")

  const showArrow = activeTool === "arrow" || selected.some((el) => el.type === "arrow")

  const showText = activeTool === "text" || selected.some((el) => el.type === "text") || boundText !== undefined

  const showStrokeShapeOptions =
    activeTool !== "text" &&
    activeTool !== "hand" &&
    activeTool !== "eraser" &&
    (selected.length === 0 || selected.some((el) => el.type !== "text" && el.type !== "image" && el.type !== "frame"))

  const hasGroup = selected.some((el) => el.groupIds.length > 0)
  const anyLocked = selected.some((el) => el.locked)

  return (
    <TooltipProvider delay={350}>
      <aside
        aria-label={m.whiteboard_style_panel()}
        className="pointer-events-auto flex max-h-full w-52 flex-col gap-3 scrollbar-gutter-stable overflow-y-auto rounded-xl border border-border bg-popover/95 p-3 shadow-sm backdrop-blur-md"
      >
        <Section label={m.whiteboard_style_stroke()}>
          <ColorRow
            palette={STROKE_PALETTE}
            current={strokeColor}
            onChange={(color) => onUpdateStyle({ strokeColor: color })}
          />
        </Section>

        {showFill && (
          <>
            <Section label={m.whiteboard_style_fill()}>
              <ColorRow
                palette={FILL_PALETTE}
                current={backgroundColor}
                includeTransparent
                onChange={(color) => onUpdateStyle({ backgroundColor: color })}
              />
            </Section>
            {backgroundColor !== "transparent" && (
              <Section label={m.whiteboard_style_fill_style()}>
                <div className="flex gap-1">
                  <ToggleChip
                    active={fillStyle === "solid"}
                    label={m.whiteboard_style_fill_solid()}
                    onClick={() => onUpdateStyle({ fillStyle: "solid" })}
                  >
                    <FillIcon variant="solid" />
                  </ToggleChip>
                  <ToggleChip
                    active={fillStyle === "hachure"}
                    label={m.whiteboard_style_fill_hachure()}
                    onClick={() => onUpdateStyle({ fillStyle: "hachure" })}
                  >
                    <FillIcon variant="hachure" />
                  </ToggleChip>
                  <ToggleChip
                    active={fillStyle === "cross-hatch"}
                    label={m.whiteboard_style_fill_cross_hatch()}
                    onClick={() => onUpdateStyle({ fillStyle: "cross-hatch" })}
                  >
                    <FillIcon variant="cross-hatch" />
                  </ToggleChip>
                </div>
              </Section>
            )}
          </>
        )}

        {showStrokeShapeOptions && (
          <>
            <Section label={m.whiteboard_style_stroke_width()}>
              <div className="flex gap-1">
                {(
                  [
                    [1, m.whiteboard_style_stroke_thin()],
                    [2, m.whiteboard_style_stroke_medium()],
                    [4, m.whiteboard_style_stroke_bold()],
                  ] as const
                ).map(([w, label]) => (
                  <ToggleChip
                    key={w}
                    active={strokeWidth === w}
                    label={label}
                    onClick={() => onUpdateStyle({ strokeWidth: w })}
                  >
                    <span className="block w-4 rounded-full bg-current" style={{ height: w }} />
                  </ToggleChip>
                ))}
              </div>
            </Section>

            <Section label={m.whiteboard_style_stroke_style()}>
              <div className="flex gap-1">
                <ToggleChip
                  active={strokeStyle === "solid"}
                  label={m.whiteboard_style_solid()}
                  onClick={() => onUpdateStyle({ strokeStyle: "solid" })}
                >
                  <StrokeStyleIcon variant="solid" />
                </ToggleChip>
                <ToggleChip
                  active={strokeStyle === "dashed"}
                  label={m.whiteboard_style_dashed()}
                  onClick={() => onUpdateStyle({ strokeStyle: "dashed" })}
                >
                  <StrokeStyleIcon variant="dashed" />
                </ToggleChip>
                <ToggleChip
                  active={strokeStyle === "dotted"}
                  label={m.whiteboard_style_dotted()}
                  onClick={() => onUpdateStyle({ strokeStyle: "dotted" })}
                >
                  <StrokeStyleIcon variant="dotted" />
                </ToggleChip>
              </div>
            </Section>

            <Section label={m.whiteboard_style_sloppiness()}>
              <div className="flex gap-1">
                <ToggleChip
                  active={roughness === 0}
                  label={m.whiteboard_style_architect()}
                  onClick={() => onUpdateStyle({ roughness: 0 })}
                >
                  <RoughnessIcon level={0} />
                </ToggleChip>
                <ToggleChip
                  active={roughness === 1}
                  label={m.whiteboard_style_artist()}
                  onClick={() => onUpdateStyle({ roughness: 1 })}
                >
                  <RoughnessIcon level={1} />
                </ToggleChip>
                <ToggleChip
                  active={roughness >= 2}
                  label={m.whiteboard_style_cartoonist()}
                  onClick={() => onUpdateStyle({ roughness: 2 })}
                >
                  <RoughnessIcon level={2} />
                </ToggleChip>
              </div>
            </Section>
          </>
        )}

        {showEdges && (
          <Section label={m.whiteboard_style_edges()}>
            <div className="flex gap-1">
              <ToggleChip
                active={!rounded}
                label={m.whiteboard_style_sharp()}
                onClick={() => onUpdateStyle({ rounded: false })}
              >
                <span className="text-2xs">{m.whiteboard_style_sharp()}</span>
              </ToggleChip>
              <ToggleChip
                active={rounded}
                label={m.whiteboard_style_rounded()}
                onClick={() => onUpdateStyle({ rounded: true })}
              >
                <span className="text-2xs">{m.whiteboard_style_rounded()}</span>
              </ToggleChip>
            </div>
          </Section>
        )}

        {showArrow && (
          <>
            <Section label={m.whiteboard_style_arrow_type()}>
              <div className="flex gap-1">
                <ToggleChip
                  active={arrowRouting === "straight"}
                  label={m.whiteboard_style_arrow_straight()}
                  onClick={() => onUpdateStyle({ arrowRouting: "straight" })}
                >
                  <RoutingIcon routing="straight" />
                </ToggleChip>
                <ToggleChip
                  active={arrowRouting === "curved"}
                  label={m.whiteboard_style_arrow_curved()}
                  onClick={() => onUpdateStyle({ arrowRouting: "curved" })}
                >
                  <RoutingIcon routing="curved" />
                </ToggleChip>
                <ToggleChip
                  active={arrowRouting === "elbow"}
                  label={m.whiteboard_style_arrow_elbow()}
                  onClick={() => onUpdateStyle({ arrowRouting: "elbow" })}
                >
                  <RoutingIcon routing="elbow" />
                </ToggleChip>
              </div>
            </Section>
            <Section label={m.whiteboard_style_arrowheads()}>
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  aria-label={m.whiteboard_style_arrowhead_start()}
                  value={startArrowhead === null ? "" : baseArrowhead(startArrowhead)}
                  onChange={(event) =>
                    onUpdateStyle({
                      startArrowhead: (event.target.value === "" ? null : event.target.value) as Arrowhead | null,
                    })
                  }
                  className="h-7 rounded-md border border-border bg-background px-1.5 text-2xs text-foreground outline-none focus-visible:border-ring"
                >
                  {ARROWHEAD_OPTIONS.map((opt) => (
                    <option key={opt.value ?? "none"} value={opt.value ?? ""}>
                      {opt.label()}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={m.whiteboard_style_arrowhead_end()}
                  value={endArrowhead === null ? "" : baseArrowhead(endArrowhead)}
                  onChange={(event) =>
                    onUpdateStyle({
                      endArrowhead: (event.target.value === "" ? null : event.target.value) as Arrowhead | null,
                    })
                  }
                  className="h-7 rounded-md border border-border bg-background px-1.5 text-2xs text-foreground outline-none focus-visible:border-ring"
                >
                  {ARROWHEAD_OPTIONS.map((opt) => (
                    <option key={opt.value ?? "none"} value={opt.value ?? ""}>
                      {opt.label()}
                    </option>
                  ))}
                </select>
              </div>
            </Section>
          </>
        )}

        {showText && (
          <>
            <Section label={m.whiteboard_style_font_family()}>
              <div className="flex gap-1">
                <ToggleChip
                  active={fontFamily === FONT_SANS}
                  label={m.whiteboard_style_font_sans()}
                  onClick={() => onUpdateStyle({ fontFamily: FONT_SANS })}
                >
                  <span className="text-2xs">{m.whiteboard_style_font_sans()}</span>
                </ToggleChip>
                <ToggleChip
                  active={fontFamily === FONT_HAND}
                  label={m.whiteboard_style_font_hand()}
                  onClick={() => onUpdateStyle({ fontFamily: FONT_HAND })}
                >
                  <span className="text-2xs">{m.whiteboard_style_font_hand()}</span>
                </ToggleChip>
                <ToggleChip
                  active={fontFamily === FONT_MONO}
                  label={m.whiteboard_style_font_mono()}
                  onClick={() => onUpdateStyle({ fontFamily: FONT_MONO })}
                >
                  <span className="font-mono text-2xs">{m.whiteboard_style_font_mono()}</span>
                </ToggleChip>
              </div>
            </Section>

            <Section label={m.whiteboard_style_font_size()}>
              <div className="flex gap-1">
                {FONT_SIZES.map((size) => (
                  <ToggleChip
                    key={size}
                    active={fontSize === size}
                    label={`${size}px`}
                    onClick={() => onUpdateStyle({ fontSize: size })}
                  >
                    <span className="text-2xs tabular-nums">{size}</span>
                  </ToggleChip>
                ))}
              </div>
            </Section>

            <Section label={m.whiteboard_style_text_align()}>
              <div className="flex gap-1">
                {(
                  [
                    ["left", m.whiteboard_style_align_left(), <RiAlignLeft key="l" className="size-3.5" aria-hidden />],
                    [
                      "center",
                      m.whiteboard_style_align_center(),
                      <RiAlignCenter key="c" className="size-3.5" aria-hidden />,
                    ],
                    [
                      "right",
                      m.whiteboard_style_align_right(),
                      <RiAlignRight key="r" className="size-3.5" aria-hidden />,
                    ],
                  ] as readonly [TextAlign, string, React.ReactNode][]
                ).map(([align, label, icon]) => (
                  <ToggleChip
                    key={align}
                    active={textAlign === align}
                    label={label}
                    onClick={() => onUpdateStyle({ textAlign: align })}
                  >
                    {icon}
                  </ToggleChip>
                ))}
              </div>
            </Section>
          </>
        )}

        <Section label={`${m.whiteboard_style_opacity()} (${opacity}%)`}>
          <input
            type="range"
            min={10}
            max={100}
            step={5}
            aria-label={m.whiteboard_style_opacity()}
            value={opacity}
            onChange={(event) => onUpdateStyle({ opacity: Number(event.target.value) })}
            className="h-1.5 w-full cursor-pointer accent-primary"
          />
        </Section>

        {selected.length > 0 && (
          <>
            <Section label={m.whiteboard_style_layers()}>
              <div className="flex gap-1">
                <ToggleChip active={false} label={m.whiteboard_layer_back()} onClick={() => onReorder("back")}>
                  <RiSendToBack className="size-3.5" aria-hidden />
                </ToggleChip>
                <ToggleChip active={false} label={m.whiteboard_layer_backward()} onClick={() => onReorder("backward")}>
                  <RiSendBackward className="size-3.5" aria-hidden />
                </ToggleChip>
                <ToggleChip active={false} label={m.whiteboard_layer_forward()} onClick={() => onReorder("forward")}>
                  <RiBringForward className="size-3.5" aria-hidden />
                </ToggleChip>
                <ToggleChip active={false} label={m.whiteboard_layer_front()} onClick={() => onReorder("front")}>
                  <RiBringToFront className="size-3.5" aria-hidden />
                </ToggleChip>
              </div>
            </Section>

            {selected.length >= 2 && (
              <Section label={m.whiteboard_style_align()}>
                <div className="grid grid-cols-4 gap-1">
                  <ToggleChip active={false} label={m.whiteboard_align_left()} onClick={() => onAlign("left")}>
                    <RiAlignItemLeftLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                  <ToggleChip active={false} label={m.whiteboard_align_center_x()} onClick={() => onAlign("centerX")}>
                    <RiAlignItemHorizontalCenterLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                  <ToggleChip active={false} label={m.whiteboard_align_right()} onClick={() => onAlign("right")}>
                    <RiAlignItemRightLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                  <ToggleChip
                    active={false}
                    label={m.whiteboard_distribute_h()}
                    onClick={() => onDistribute("horizontal")}
                  >
                    <DistributeHIcon />
                  </ToggleChip>
                  <ToggleChip active={false} label={m.whiteboard_align_top()} onClick={() => onAlign("top")}>
                    <RiAlignItemTopLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                  <ToggleChip active={false} label={m.whiteboard_align_center_y()} onClick={() => onAlign("centerY")}>
                    <RiAlignItemVerticalCenterLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                  <ToggleChip active={false} label={m.whiteboard_align_bottom()} onClick={() => onAlign("bottom")}>
                    <RiAlignItemBottomLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                  <ToggleChip
                    active={false}
                    label={m.whiteboard_distribute_v()}
                    onClick={() => onDistribute("vertical")}
                  >
                    <DistributeVIcon />
                  </ToggleChip>
                </div>
              </Section>
            )}

            <Section label={m.whiteboard_style_actions()}>
              <div className="flex gap-1">
                {selected.length >= 2 && (
                  <ToggleChip
                    active={hasGroup}
                    label={hasGroup ? m.whiteboard_action_ungroup() : m.whiteboard_action_group()}
                    onClick={hasGroup ? onUngroup : onGroup}
                  >
                    <RiGroupLine className="size-3.5" aria-hidden />
                  </ToggleChip>
                )}
                <ToggleChip
                  active={anyLocked}
                  label={anyLocked ? m.whiteboard_action_unlock() : m.whiteboard_action_lock()}
                  onClick={onToggleLock}
                >
                  {anyLocked ? (
                    <RiLockLine className="size-3.5" aria-hidden />
                  ) : (
                    <RiLockUnlockLine className="size-3.5" aria-hidden />
                  )}
                </ToggleChip>
                <ToggleChip active={false} label={m.whiteboard_action_duplicate()} onClick={onDuplicate}>
                  <RiFileCopyLine className="size-3.5" aria-hidden />
                </ToggleChip>
                <ToggleChip active={false} label={m.whiteboard_action_delete()} onClick={onDelete}>
                  <RiDeleteBinLine className="size-3.5" aria-hidden />
                </ToggleChip>
              </div>
            </Section>
          </>
        )}
      </aside>
    </TooltipProvider>
  )
}
