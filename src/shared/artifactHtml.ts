import { injectDataClient } from "./artifactData.ts"
import { injectProblemReporter } from "./artifactProblems.ts"
import { type ArtifactTheme, injectArtifactTheme } from "./artifactTheme.ts"

export const prepareArtifactHtml = (html: string, theme: ArtifactTheme | undefined) => {
  const hosted = injectProblemReporter(injectDataClient(html))
  return theme === undefined ? hosted : injectArtifactTheme(hosted, theme)
}
