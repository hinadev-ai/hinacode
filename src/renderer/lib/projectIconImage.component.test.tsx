import { useEffect } from "react"
// FIXME: projectIconImage loads this on demand, which can use up the whole wait on a busy machine
import "react-dom/server"
import { expect, test, vi } from "vitest"
import { render } from "vitest-browser-react"
import { projectIconImage } from "./projectIconImage.ts"

const paintedPixels = async (source: string) => {
  const image = new Image()
  image.src = source
  await image.decode()
  const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, image.width, image.height)
  return data.filter((value, index) => index % 4 === 3 && value > 0).length
}

function DrawsInEffect({ onDrawn }: { onDrawn: (image: string) => void }) {
  useEffect(() => {
    void projectIconImage("coin").then(onDrawn)
  }, [onDrawn])
  return null
}

test("draws an icon as a PNG for the macOS menu, from an effect as the tray sync does", async () => {
  const onDrawn = vi.fn<(image: string) => void>()
  await render(<DrawsInEffect onDrawn={onDrawn} />)
  await vi.waitFor(() => expect(onDrawn).toHaveBeenCalledOnce())
  const image = onDrawn.mock.calls[0]![0]
  expect(image).toMatch(/^data:image\/png;base64,/)
  expect(await paintedPixels(image)).toBeGreaterThan(100)
})
