import type { ImagePickerAsset } from "expo-image-picker"
import { expect, it, vi } from "vitest"

vi.mock("react-native", () => ({ Platform: { OS: "web" } }))
vi.mock("expo-file-system", () => ({ File: class {} }))
vi.mock("expo-image-manipulator", () => ({ ImageManipulator: {}, SaveFormat: {} }))
vi.mock("expo-image-picker", () => ({}))

const { imageDataUrl } = await import("./stage-images")

it("reads a web image without native file-system methods", async () => {
  const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"
  const asset: ImagePickerAsset = {
    uri: `data:image/png;base64,${base64}`,
    width: 1,
    height: 1,
    base64,
    fileName: "logo.png",
  }

  await expect(imageDataUrl(asset)).resolves.toEqual({ dataUrl: asset.uri, name: "logo.png" })
})
