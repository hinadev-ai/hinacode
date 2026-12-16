import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from "@tanstack/react-router"
import { Schema } from "effect"
import { ProviderId } from "../shared/agent.ts"
import { AppShell } from "./components/AppShell.tsx"
import { registry } from "./lib/registry.ts"
import { settingsAtom } from "./lib/rpc.ts"
import { HomeRoute } from "./routes/home.tsx"
import { ThreadRoute } from "./routes/thread.tsx"

const isProviderId = Schema.is(ProviderId)

const rootRoute = createRootRoute({ component: AppShell })

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomeRoute })

const threadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/thread/$threadId",
  component: ThreadRoute,
  validateSearch: (search: Record<string, unknown>): { agent?: string } =>
    typeof search.agent === "string" ? { agent: search.agent } : {},
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: lazyRouteComponent(() => import("./routes/settings.tsx"), "SettingsRoute"),
  validateSearch: (
    search: Record<string, unknown>,
  ): { page?: string; environment?: string; provider?: ProviderId } => ({
    ...(typeof search.page === "string" ? { page: search.page } : {}),
    ...(typeof search.environment === "string" ? { environment: search.environment } : {}),
    ...(isProviderId(search.provider) ? { provider: search.provider } : {}),
  }),
  onEnter: ({ search }) => registry.refresh(settingsAtom(search.environment ?? null)),
})

const pullRequestsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pull-requests",
  component: lazyRouteComponent(() => import("./routes/pullRequests.tsx"), "PullRequestsRoute"),
  validateSearch: (search: Record<string, unknown>): { url?: string } =>
    typeof search.url === "string" ? { url: search.url } : {},
})

const botsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bots",
  component: lazyRouteComponent(() => import("./routes/bots.tsx"), "BotsRoute"),
  validateSearch: (search: Record<string, unknown>): { bot?: string } =>
    typeof search.bot === "string" ? { bot: search.bot } : {},
})

const LOCATION_KEY = "hinacode.location"

export const router = createRouter({
  routeTree: rootRoute.addChildren([homeRoute, threadRoute, settingsRoute, pullRequestsRoute, botsRoute]),
  history: createMemoryHistory({ initialEntries: [localStorage.getItem(LOCATION_KEY) ?? "/"] }),
})

router.subscribe("onResolved", ({ toLocation }) => localStorage.setItem(LOCATION_KEY, toLocation.href))

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
