import rough from "roughjs"
import { getCommonBounds, getElementLocalBox } from "./geometry.ts"
import {
  adaptColorForDarkMode,
  arrowheadGeometry,
  buildLinearPathString,
  buildRoughOptions,
  cornerRadiusForShape,
  drawElementOnCanvas,
  freedrawSvgPath,
  roundedRectPath,
  strokeDashForStyle,
  unsupportedLabel,
} from "./renderer.ts"
import { wrapTextLines } from "./scene.ts"
import {
  type ArrowElement,
  type BinaryFiles,
  type BoardElement,
  type LineElement,
  resolveFontStack,
  type ShapeElement,
  type TextElement,
} from "./types.ts"

const SVG_NS = "http://www.w3.org/2000/svg"

const svgEl = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] => {
  const el = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v))
  }
  return el
}

const drawShapeSvg = (rs: ReturnType<typeof rough.svg>, element: ShapeElement, darkMode: boolean): SVGElement => {
  const box = getElementLocalBox(element)
  const w = Math.max(1, box.width)
  const h = Math.max(1, box.height)
  const stroke = adaptColorForDarkMode(element.strokeColor, darkMode)
  const fill =
    element.backgroundColor === "transparent" ? "none" : adaptColorForDarkMode(element.backgroundColor, darkMode)

  if (element.roughness === 0 && element.fillStyle === "solid") {
    const dash = strokeDashForStyle(element.strokeStyle, element.strokeWidth)
    const common: Record<string, string | number> = {
      fill,
      stroke,
      "stroke-width": element.strokeWidth,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      ...(dash ? { "stroke-dasharray": dash.join(" ") } : {}),
    }
    if (element.type === "ellipse") {
      return svgEl("ellipse", { cx: w / 2, cy: h / 2, rx: w / 2, ry: h / 2, ...common })
    }
    if (element.type === "diamond") {
      return svgEl("path", {
        d: `M ${w / 2} 0 L ${w} ${h / 2} L ${w / 2} ${h} L 0 ${h / 2} Z`,
        ...common,
      })
    }
    const r = cornerRadiusForShape(w, h, element.roundness)
    return svgEl("rect", { x: 0, y: 0, width: w, height: h, rx: r, ry: r, ...common })
  }

  const opts = buildRoughOptions(element, darkMode)
  if (element.type === "ellipse") {
    return rs.ellipse(w / 2, h / 2, w, h, opts)
  }
  if (element.type === "diamond") {
    return rs.polygon(
      [
        [w / 2, 0],
        [w, h / 2],
        [w / 2, h],
        [0, h / 2],
      ],
      opts,
    )
  }
  const r = cornerRadiusForShape(w, h, element.roundness)
  if (r > 0) {
    return rs.path(roundedRectPath(0, 0, w, h, r), opts)
  }
  return rs.rectangle(0, 0, w, h, opts)
}

const drawLinearSvg = (
  rs: ReturnType<typeof rough.svg>,
  element: ArrowElement | LineElement,
  darkMode: boolean,
): SVGElement => {
  const g = svgEl("g", { transform: `translate(${element.x} ${element.y})` })
  if (element.points.length < 2) return g
  const closed = element.type === "line" && element.polygon === true
  const curved =
    element.roundness !== null && !(element.type === "arrow" && element.elbowed === true) && element.points.length >= 3
  const stroke = adaptColorForDarkMode(element.strokeColor, darkMode)
  const fill =
    closed && element.backgroundColor !== "transparent"
      ? adaptColorForDarkMode(element.backgroundColor, darkMode)
      : "none"

  if (element.roughness === 0) {
    const dash = strokeDashForStyle(element.strokeStyle, element.strokeWidth)
    g.append(
      svgEl("path", {
        d: buildLinearPathString(element.points, curved, closed),
        fill,
        stroke,
        "stroke-width": element.strokeWidth,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        ...(dash ? { "stroke-dasharray": dash.join(" ") } : {}),
      }),
    )
  } else {
    const opts = {
      ...buildRoughOptions(element, darkMode),
      fill: closed && element.backgroundColor !== "transparent" ? fill : undefined,
    }
    if (curved) {
      g.append(rs.path(buildLinearPathString(element.points, true, closed), opts))
    } else {
      const mutablePts: [number, number][] = element.points.map(([x, y]) => [x, y])
      g.append(closed ? rs.polygon(mutablePts, opts) : rs.linearPath(mutablePts, opts))
    }
  }

  const appendHead = (
    tip: readonly [number, number],
    from: readonly [number, number],
    type: ArrowElement["endArrowhead"],
  ) => {
    if (type === null) return
    const { path, filled } = arrowheadGeometry(tip, from, type, element.strokeWidth)
    g.append(
      svgEl("path", {
        d: path,
        fill: filled ? stroke : "none",
        stroke,
        "stroke-width": element.strokeWidth,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    )
  }

  if (element.startArrowhead !== null) {
    appendHead(element.points[0]!, element.points[1]!, element.startArrowhead)
  }
  if (element.endArrowhead !== null) {
    const last = element.points.length - 1
    appendHead(element.points[last]!, element.points[last - 1]!, element.endArrowhead)
  }
  return g
}

const drawTextSvg = (
  element: TextElement,
  container: BoardElement | undefined,
  darkMode: boolean,
  canvasBg: string,
): SVGElement => {
  const g = svgEl("g")
  if (element.text === "") return g
  const box = getElementLocalBox(element)
  const color = adaptColorForDarkMode(element.strokeColor, darkMode)
  const isArrowLabel = container !== undefined && (container.type === "arrow" || container.type === "line")
  const maxWidth =
    container !== undefined && !isArrowLabel
      ? Math.max(24, getElementLocalBox(container).width - 16)
      : isArrowLabel
        ? 240
        : undefined
  const lines = wrapTextLines(element.text, maxWidth, element.fontSize, element.fontFamily)
  const lineH = element.fontSize * element.lineHeight
  const totalH = lines.length * lineH

  if (isArrowLabel) {
    const estW = Math.max(...lines.map((l) => l.length * element.fontSize * 0.6), 24)
    g.append(
      svgEl("rect", {
        x: box.width / 2 - estW / 2 - 6,
        y: box.height / 2 - totalH / 2 - 2,
        width: estW + 12,
        height: totalH + 4,
        rx: 4,
        fill: canvasBg,
      }),
    )
  }

  const startY =
    element.verticalAlign === "middle"
      ? (box.height - totalH) / 2
      : element.verticalAlign === "bottom"
        ? box.height - totalH
        : 0
  const anchor = element.textAlign === "center" ? "middle" : element.textAlign === "right" ? "end" : "start"
  const xPos = element.textAlign === "center" ? box.width / 2 : element.textAlign === "right" ? box.width : 0

  const textEl = svgEl("text", {
    x: xPos,
    y: startY,
    fill: color,
    "font-size": element.fontSize,
    "font-family": resolveFontStack(element.fontFamily),
    "text-anchor": anchor,
    "dominant-baseline": "hanging",
  })

  for (let i = 0; i < lines.length; i += 1) {
    const tspan = svgEl("tspan", {
      x: xPos,
      y: startY + i * lineH + element.fontSize * 0.1,
      "xml:space": "preserve",
    })
    tspan.textContent = lines[i] === "" ? " " : lines[i]!
    textEl.append(tspan)
  }
  g.append(textEl)
  return g
}

export type ExportOptions = {
  readonly elements: readonly BoardElement[]
  readonly files: BinaryFiles
  readonly darkMode: boolean
  readonly padding?: number
  readonly exportBackground?: boolean
  readonly scale?: number
}

export const exportToSvg = (options: ExportOptions): SVGSVGElement => {
  const { elements, files, darkMode, padding = 24, exportBackground = true } = options
  const live = elements.filter((el) => !el.isDeleted)
  const bounds = getCommonBounds(live) ?? { x: 0, y: 0, width: 200, height: 120 }
  const vx = bounds.x - padding
  const vy = bounds.y - padding
  const vw = Math.max(1, Math.ceil(bounds.width + padding * 2))
  const vh = Math.max(1, Math.ceil(bounds.height + padding * 2))
  const canvasBg = darkMode ? "#121212" : "#ffffff"

  const svg = svgEl("svg", {
    xmlns: SVG_NS,
    viewBox: `${vx} ${vy} ${vw} ${vh}`,
    width: vw,
    height: vh,
  })

  if (exportBackground) {
    svg.append(svgEl("rect", { x: vx, y: vy, width: vw, height: vh, fill: canvasBg }))
  }

  const rs = rough.svg(svg)
  const byId = new Map(live.map((el) => [el.id, el]))
  const ordered = [...live.filter((el) => el.type === "frame"), ...live.filter((el) => el.type !== "frame")]

  for (const element of ordered) {
    const wrapper = svgEl("g", { opacity: element.opacity / 100 })
    const box = getElementLocalBox(element)

    if (element.type === "frame") {
      const borderColor = darkMode ? "rgba(255, 255, 255, 0.24)" : "rgba(0, 0, 0, 0.22)"
      const labelColor = darkMode ? "rgba(255, 255, 255, 0.62)" : "rgba(0, 0, 0, 0.54)"
      wrapper.append(
        svgEl("rect", {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          rx: 8,
          fill: darkMode ? "rgba(255, 255, 255, 0.025)" : "rgba(0, 0, 0, 0.02)",
          stroke: borderColor,
          "stroke-width": 1.5,
        }),
      )
      const label = svgEl("text", {
        x: box.x + 2,
        y: box.y - 6,
        fill: labelColor,
        "font-size": 13,
        "font-weight": 500,
        "font-family": resolveFontStack(2),
      })
      label.textContent = element.name ?? "Frame"
      wrapper.append(label)
      svg.append(wrapper)
      continue
    }

    if (element.type === "freedraw") {
      const d = freedrawSvgPath(element)
      if (d !== "") {
        wrapper.append(svgEl("path", { d, fill: adaptColorForDarkMode(element.strokeColor, darkMode) }))
      }
      svg.append(wrapper)
      continue
    }

    if (element.type === "arrow" || element.type === "line") {
      wrapper.append(drawLinearSvg(rs, element, darkMode))
      svg.append(wrapper)
      continue
    }

    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    const deg = (element.angle * 180) / Math.PI
    const transform =
      element.angle !== 0
        ? `translate(${cx} ${cy}) rotate(${deg}) translate(${-box.width / 2} ${-box.height / 2})`
        : `translate(${box.x} ${box.y})`
    const inner = svgEl("g", { transform })

    if (element.type === "rectangle" || element.type === "diamond" || element.type === "ellipse") {
      inner.append(drawShapeSvg(rs, element, darkMode))
    } else if (element.type === "text") {
      const container = element.containerId !== null ? byId.get(element.containerId) : undefined
      inner.append(drawTextSvg(element, container, darkMode, canvasBg))
    } else if (element.type === "image" && element.fileId !== null) {
      const file = files[element.fileId]
      if (file !== undefined) {
        const { crop } = element
        const view = svgEl("svg", {
          width: box.width,
          height: box.height,
          viewBox: crop ? `${crop.x} ${crop.y} ${crop.width} ${crop.height}` : `0 0 ${box.width} ${box.height}`,
          preserveAspectRatio: "none",
        })
        view.append(
          svgEl("image", {
            x: 0,
            y: 0,
            width: crop ? crop.naturalWidth : box.width,
            height: crop ? crop.naturalHeight : box.height,
            href: file.dataURL,
            preserveAspectRatio: "none",
          }),
        )
        inner.append(view)
      }
    } else if (element.type === "unsupported") {
      const color = adaptColorForDarkMode(element.strokeColor, darkMode)
      const label = svgEl("text", {
        x: box.width / 2,
        y: box.height / 2,
        fill: color,
        "font-size": 13,
        "font-family": resolveFontStack(2),
        "text-anchor": "middle",
        "dominant-baseline": "middle",
      })
      label.textContent = unsupportedLabel(element)
      inner.append(
        svgEl("rect", {
          width: box.width,
          height: box.height,
          fill: "none",
          stroke: color,
          "stroke-dasharray": "6 4",
        }),
        label,
      )
    }

    wrapper.append(inner)
    svg.append(wrapper)
  }

  return svg
}

const preloadImages = async (elements: readonly BoardElement[], files: BinaryFiles): Promise<void> => {
  const needed = elements.flatMap((el) => (el.type === "image" && el.fileId !== null ? [el.fileId] : []))
  if (needed.length === 0 || typeof Image === "undefined") return
  await Promise.all(
    needed.map(
      (fileId) =>
        new Promise<void>((resolve) => {
          const file = files[fileId]
          if (file === undefined) return resolve()
          const img = new Image()
          img.addEventListener("load", () => resolve(), { once: true })
          img.addEventListener("error", () => resolve(), { once: true })
          img.src = file.dataURL
        }),
    ),
  )
}

export const exportToPngBlob = async (options: ExportOptions): Promise<Blob> => {
  const { elements, files, darkMode, padding = 16, exportBackground = true, scale = 2 } = options
  const live = elements.filter((el) => !el.isDeleted)
  await preloadImages(live, files)
  const bounds = getCommonBounds(live) ?? { x: 0, y: 0, width: 200, height: 120 }
  const width = Math.max(1, Math.ceil(bounds.width + padding * 2))
  const height = Math.max(1, Math.ceil(bounds.height + padding * 2))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext("2d")
  if (ctx === null) throw new Error("Canvas 2D context unavailable")

  const canvasBg = darkMode ? "#121212" : "#ffffff"
  ctx.save()
  ctx.scale(scale, scale)
  if (exportBackground) {
    ctx.fillStyle = canvasBg
    ctx.fillRect(0, 0, width, height)
  }
  ctx.translate(-bounds.x + padding, -bounds.y + padding)

  const byId = new Map(live.map((el) => [el.id, el]))
  const rc = rough.canvas(canvas)
  const ordered = [...live.filter((el) => el.type === "frame"), ...live.filter((el) => el.type !== "frame")]
  for (const element of ordered) {
    drawElementOnCanvas(ctx, rc, element, byId, files, { darkMode, canvasBg })
  }
  ctx.restore()

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob !== null) resolve(blob)
      else reject(new Error("Failed to encode PNG"))
    }, "image/png")
  })
}
