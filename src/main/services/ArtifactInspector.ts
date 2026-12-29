import { Context, Effect, Layer, Semaphore } from "effect"
import type { ArtifactSnapshot } from "../../shared/artifactShare.ts"
import type { ArtifactTheme } from "../../shared/artifactTheme.ts"

export const INSPECTION_VIEWPORT = { width: 400, height: 720 } as const
export const PREVIEW_VIEWPORT = { width: 640, height: 400 } as const

export interface ArtifactScreenshot {
  readonly data: Uint8Array
  readonly mimeType: string
}

export interface ArtifactInspection {
  readonly errors: ReadonlyArray<string>
  readonly pageWidth: number
  readonly pastTheEdge: ReadonlyArray<string>
  readonly screenshot: ArtifactScreenshot
}

export class ArtifactInspector extends Context.Service<
  ArtifactInspector,
  {
    readonly setTheme: (theme: ArtifactTheme) => Effect.Effect<void>
    readonly inspect: (id: string, entry: string) => Effect.Effect<ArtifactInspection | null>
    readonly capturePreview: (
      id: string,
      entry: string,
      scheme: "light" | "dark",
    ) => Effect.Effect<ArtifactScreenshot | null>
    readonly captureCover: (snapshot: ArtifactSnapshot) => Effect.Effect<string | null>
  }
>()("hinacode/ArtifactInspector") {}

export type InspectPage = (id: string, entry: string, theme: ArtifactTheme | undefined) => Promise<ArtifactInspection>
export type CapturePreviewPage = (
  id: string,
  entry: string,
  scheme: "light" | "dark",
  theme: ArtifactTheme | undefined,
) => Promise<ArtifactScreenshot>
export type CaptureCoverPage = (snapshot: ArtifactSnapshot) => Promise<string | null>

const MAX_PAGES_RENDERING = 2

export const layerWith = (
  inspectPage: InspectPage,
  capturePreviewPage?: CapturePreviewPage,
  captureCoverPage?: CaptureCoverPage,
) =>
  Layer.sync(ArtifactInspector, () => {
    let theme: ArtifactTheme | undefined
    const rendering = Semaphore.makeUnsafe(MAX_PAGES_RENDERING)
    return ArtifactInspector.of({
      setTheme: (next) =>
        Effect.sync(() => {
          theme = next
        }),
      inspect: (id, entry) =>
        Effect.tryPromise(() => inspectPage(id, entry, theme)).pipe(
          Effect.uninterruptible,
          rendering.withPermits(1),
          Effect.catch((cause) => Effect.as(Effect.logWarning("could not inspect artifact", id, cause), null)),
        ),
      capturePreview: (id, entry, scheme) =>
        capturePreviewPage === undefined
          ? Effect.succeed(null)
          : Effect.tryPromise(() => capturePreviewPage(id, entry, scheme, theme)).pipe(
              Effect.uninterruptible,
              rendering.withPermits(1),
              Effect.catch((cause) =>
                Effect.as(Effect.logWarning("could not capture artifact preview", id, cause), null),
              ),
            ),
      captureCover: (snapshot) =>
        captureCoverPage === undefined
          ? Effect.succeed(null)
          : Effect.tryPromise(() => captureCoverPage(snapshot)).pipe(
              Effect.catch((cause) => Effect.as(Effect.logWarning("could not capture a share cover", cause), null)),
            ),
    })
  })

export const unavailable = Layer.succeed(
  ArtifactInspector,
  ArtifactInspector.of({
    setTheme: () => Effect.void,
    inspect: () => Effect.succeed(null),
    capturePreview: () => Effect.succeed(null),
    captureCover: () => Effect.succeed(null),
  }),
)

const bullet = (line: string) => `- ${line}`

export const describeInspection = ({ errors, pageWidth, pastTheEdge }: ArtifactInspection) => {
  const { width } = INSPECTION_VIEWPORT
  const findings = [
    ...(errors.length === 0 ? [] : [`Console errors:\n${errors.map((error) => `  ${bullet(error)}`).join("\n")}`]),
    ...(pageWidth <= width
      ? []
      : [
          `The page is ${pageWidth}px wide and scrolls sideways in a ${width}px panel.${pastTheEdge.length === 0 ? "" : ` Past the edge: ${pastTheEdge.join(", ")}.`}`,
        ]),
  ]
  const summary =
    findings.length === 0
      ? `Rendered at ${width}px, the side panel's usual width: no console errors and no sideways scroll.`
      : `Rendered at ${width}px, the side panel's usual width. Fix these and publish again:\n${findings.map(bullet).join("\n")}`
  return `${summary}\nThe screenshot shows the top of the page as the developer first sees it.`
}
