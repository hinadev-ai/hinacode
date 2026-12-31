import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from "@tanstack/react-router"
import { Schema } from "effect"
import { ProviderId } from "../shared/agent.ts"
import { threadWindowEntry } from "../shared/threadWindows.ts"
import { AppShell } from "./components/AppShell.tsx"
import { ThreadWindowShell } from "./components/ThreadWindowShell.tsx"
import { registry } from "./lib/registry.ts"
import { settingsAtom } from "./lib/rpc.ts"
import { windowRole } from "./lib/windowEntry.ts"
import { HomeRoute } from "./routes/home.tsx"
import { ThreadRoute } from "./routes/thread.tsx"

const isProviderId = Schema.is(ProviderId)

const threadWindowId = windowRole.kind === "thread" ? windowRole.threadId : null

const ThreadWindowRoot = () => (threadWindowId === null ? null : <ThreadWindowShell threadId={threadWindowId} />)

const rootRoute = createRootRoute({ component: threadWindowId === null ? AppShell : ThreadWindowRoot })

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

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/projects",
  component: lazyRouteComponent(() => import("./components/bots/ProjectsPage.tsx"), "ProjectsPage"),
})

const pipelinesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pipelines",
  component: lazyRouteComponent(() => import("./routes/pipelines.tsx"), "PipelinesRoute"),
})

const LOCATION_KEY = "hinacode.location"
const REMOVED_BOTS_PAGE = "/bots"

const lastLocation = () => {
  const saved = localStorage.getItem(LOCATION_KEY)
  return saved === null || saved === REMOVED_BOTS_PAGE ? "/" : saved
}

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    homeRoute,
    threadRoute,
    settingsRoute,
    pullRequestsRoute,
    projectsRoute,
    pipelinesRoute,
  ]),
  history: createMemoryHistory({
    initialEntries: [threadWindowId === null ? lastLocation() : threadWindowEntry(threadWindowId)],
  }),
})

if (threadWindowId === null)
  router.subscribe("onResolved", ({ toLocation }) => localStorage.setItem(LOCATION_KEY, toLocation.href))

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
