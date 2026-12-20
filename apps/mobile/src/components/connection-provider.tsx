import { RegistryContext } from "@effect/atom-react"
import { type ReactNode, Suspense, use } from "react"
import { registry } from "@/lib/remote"
import { isAppStarted, startApp, startAppSync } from "@/lib/start-app"

if (!startAppSync()) void startApp()

export function ConnectionProvider({ children }: { children: ReactNode }) {
  if (isAppStarted()) return <RegistryContext value={registry}>{children}</RegistryContext>
  return (
    <RegistryContext value={registry}>
      <Suspense fallback={null}>
        <Started>{children}</Started>
      </Suspense>
    </RegistryContext>
  )
}

function Started({ children }: { children: ReactNode }) {
  use(startApp())
  return children
}
