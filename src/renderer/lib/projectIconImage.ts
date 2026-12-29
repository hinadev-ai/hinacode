import { createElement } from "react"
import type { ProjectIconId } from "../../shared/projectIcons.ts"
import { projectIcons } from "../components/ProjectMark.tsx"

const SIZE = 32

const draw = async (id: ProjectIconId) => {
  const { renderToStaticMarkup } = await import("react-dom/server")
  const markup = renderToStaticMarkup(
    createElement(projectIcons[id], {
      xmlns: "http://www.w3.org/2000/svg",
      width: SIZE,
      height: SIZE,
      style: { color: "black" },
    }),
  )
  const image = new Image(SIZE, SIZE)
  image.src = `data:image/svg+xml,${encodeURIComponent(markup)}`
  await image.decode()
  const canvas = document.createElement("canvas")
  canvas.width = SIZE
  canvas.height = SIZE
  canvas.getContext("2d")?.drawImage(image, 0, 0, SIZE, SIZE)
  return canvas.toDataURL("image/png")
}

const drawn = new Map<ProjectIconId, string>()

export const projectIconImage = async (id: ProjectIconId) => {
  const image = drawn.get(id) ?? (await draw(id))
  drawn.set(id, image)
  return image
}
