import { useAtomValue } from "@effect/atom-react"
import type { Artifact, SheetWorkbook, WhiteboardScene } from "@shared/artifact.ts"
import type { ArtifactTheme } from "@shared/artifactTheme.ts"
import { escapeText } from "@shared/documentPrint.ts"
import { cellDisplayText, formatAddress, tabBounds } from "@hinacode/artifacts/sheet-model"
import { Cause, Effect, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { Stack, useLocalSearchParams } from "expo-router"
import { type ComponentProps, startTransition, useState } from "react"
import { ActivityIndicator, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { WebView } from "react-native-webview"
import { ArtifactBar } from "@/components/artifact-bar"
import { Failure } from "@/components/files"
import { EmptyState, Notice } from "@/components/ui"
import { ChartColors, Colors, type Palette } from "@/constants/theme"
import { useThreadConnection, useThreadServer } from "@/hooks/use-server"
import { type Scheme, useScheme, useTheme } from "@/hooks/use-theme"
import { type StagedPage, stagePage, type ThemedPage, themePage } from "@/lib/artifact-page"
import { onEvent, request, RpcError } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { openWebUrl } from "@/lib/open-url"
import { beforeFirstHandshake, familyOf } from "@/lib/remote"
import { drawWhiteboard, whiteboardHtml } from "@/lib/whiteboard-drawing"
import { useThreads } from "@/stores/threads"

type Params = { id: string; artifactId: string; title?: string }

type Viewable =
  | { readonly kind: "page"; readonly artifact: Artifact; readonly page: StagedPage }
  | { readonly kind: "whiteboard"; readonly artifact: Artifact; readonly scene: WhiteboardScene }
  | { readonly kind: "sheet"; readonly artifact: Artifact; readonly workbook: SheetWorkbook }

type LoadRequest = Parameters<NonNullable<ComponentProps<typeof WebView>["onShouldStartLoadWithRequest"]>>[0]

const TITLE_INSET = 120

const touches = (id: string) => (event: Parameters<Parameters<typeof onEvent>[0]>[0]) =>
  (event.type === "artifact.updated" && event.artifact.id === id) ||
  (event.type === "artifact.removed" && event.id === id)

const viewableAtom = familyOf((id: string, server: string | null, _attempt: number) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    get.addFinalizer(onEvent((event) => touches(id)(event) && get.refreshSelf()))
    const options = server === null ? undefined : { server }
    return Effect.gen(function* () {
      const artifact = (yield* request("artifacts.list", undefined, options)).find((found) => found.id === id)
      if (artifact === undefined) return yield* Effect.fail(new RpcError("NotFound", copy("mobile_artifact_removed")))
      if (artifact.kind === "whiteboard") {
        const { scene } = yield* request("artifacts.readWhiteboard", { id }, options)
        return { kind: "whiteboard", artifact, scene } satisfies Viewable
      }
      if (artifact.kind === "sheet") {
        const { workbook } = yield* request("artifacts.readSheet", { id }, options)
        return { kind: "sheet", artifact, workbook } satisfies Viewable
      }
      const page = yield* Effect.tryPromise({
        try: () => stagePage(artifact, options?.server),
        catch: (cause) => (cause instanceof RpcError ? cause : new RpcError("StageFailed", errorText(cause))),
      })
      return { kind: "page", artifact, page } satisfies Viewable
    })
  }),
)

const pageTheme = (theme: Palette, scheme: Scheme): ArtifactTheme => {
  const lanes = ChartColors[scheme]
  return {
    scheme,
    tokens: {
      "--background": theme.background,
      "--foreground": theme.text,
      "--popover": theme.card,
      "--secondary": theme.surface,
      "--muted": theme.surface,
      "--muted-foreground": theme.textMuted,
      "--accent": theme.surface,
      "--accent-foreground": theme.text,
      "--border": theme.border,
      "--input": theme.border,
      "--ring": theme.primary,
      "--primary": theme.text,
      "--primary-foreground": theme.background,
      "--working": theme.primary,
      "--destructive": theme.danger,
      "--attention": theme.attention,
      "--success": theme.running,
      "--graph-lane-0": lanes[5]!,
      "--graph-lane-1": lanes[0]!,
      "--graph-lane-2": lanes[1]!,
      "--graph-lane-3": lanes[2]!,
      "--graph-lane-4": lanes[3]!,
      "--graph-lane-5": lanes[4]!,
      "--radius": "10px",
    },
  }
}

const themedPageAtom = familyOf((page: StagedPage, scheme: Scheme, _attempt: number) =>
  Atom.make(() =>
    Effect.tryPromise({
      try: () => themePage(page, pageTheme(Colors[scheme], scheme)),
      catch: (cause) => new RpcError("StageFailed", errorText(cause)),
    }),
  ),
)

const RELOADS_AFTER_CRASH = 2

const staysInPage = (load: LoadRequest, page: ThemedPage) => {
  if (load.url.startsWith(page.directory)) return true
  if (/^file:/i.test(load.url)) return false
  if (!load.isTopFrame) return true
  if (load.navigationType === "click" && /^https?:/i.test(load.url)) openWebUrl(load.url)
  return false
}

export default function ArtifactScreen() {
  const theme = useTheme()
  const { id, artifactId, title } = useLocalSearchParams<Params>()
  const thread = useThreads((state) => state.byId[id])
  const loaded = useThreads((state) => state.status === "ready")
  return (
    <SafeAreaView edges={["bottom"]} style={[styles.flex, { backgroundColor: theme.background }]}>
      {thread !== undefined ? (
        <>
          <ArtifactBody key={artifactId} threadId={id} artifactId={artifactId} initialTitle={title ?? ""} />
          <ArtifactBar thread={thread} artifactId={artifactId} />
        </>
      ) : loaded ? (
        <EmptyState icon="Question" title={copy("mobile_thread_missing")} />
      ) : (
        <Loading />
      )}
    </SafeAreaView>
  )
}

function ArtifactBody({
  threadId,
  artifactId,
  initialTitle,
}: {
  threadId: string
  artifactId: string
  initialTitle: string
}) {
  const server = useThreadServer(threadId)?.id
  const connected = useThreadConnection(threadId) === "connected"
  const [attempt, setAttempt] = useState(0)
  const result = useAtomValue(viewableAtom(artifactId, server ?? null, attempt))
  const viewable = Option.getOrUndefined(AsyncResult.value(result))
  const failed = AsyncResult.isFailure(result) && !result.waiting
  const title = viewable?.artifact.title ?? initialTitle

  return (
    <View style={styles.flex}>
      <Stack.Screen
        options={{
          title,
          headerTitle: () => <ArtifactTitle title={title} version={viewable?.artifact.version ?? null} />,
        }}
      />
      {!connected && (
        <View style={styles.banner}>
          <Notice text={copy("mobile_reconnecting_banner")} tone="attention" />
        </View>
      )}
      {failed ? (
        <Failure
          message={errorText(Cause.squash(result.cause))}
          onRetry={() => startTransition(() => setAttempt(attempt + 1))}
        />
      ) : viewable === undefined ? (
        <Loading />
      ) : viewable.kind === "page" ? (
        <PageView page={viewable.page} title={title} />
      ) : viewable.kind === "sheet" ? (
        <SheetReadView workbook={viewable.workbook} title={title} />
      ) : (
        <WhiteboardView scene={viewable.scene} title={title} />
      )}
    </View>
  )
}

function PageView({ page, title }: { page: StagedPage; title: string }) {
  const theme = useTheme()
  const scheme = useScheme()
  const [attempt, setAttempt] = useState(0)
  const [crashes, setCrashes] = useState(0)
  const result = useAtomValue(themedPageAtom(page, scheme, attempt))
  const themed = Option.getOrUndefined(AsyncResult.value(result))
  const failed = AsyncResult.isFailure(result) && !result.waiting
  const reload = () => startTransition(() => setCrashes(crashes + 1))
  if (failed)
    return (
      <Failure
        message={errorText(Cause.squash(result.cause))}
        onRetry={() => startTransition(() => setAttempt(attempt + 1))}
      />
    )
  if (themed === undefined) return <Loading />
  if (crashes > RELOADS_AFTER_CRASH)
    return <Failure message={copy("mobile_artifact_crashed")} onRetry={() => startTransition(() => setCrashes(0))} />
  return (
    <WebView
      key={`${themed.entry}:${crashes}`}
      testID="artifact-page"
      accessibilityLabel={title}
      source={{ uri: themed.entry }}
      originWhitelist={["file://*", "http://*", "https://*", "about:*", "data:*", "blob:*"]}
      allowingReadAccessToURL={themed.directory}
      allowFileAccess
      incognito
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={(load) => staysInPage(load, themed)}
      onContentProcessDidTerminate={reload}
      onRenderProcessGone={reload}
      startInLoadingState
      renderLoading={() => <Loading />}
      style={[styles.flex, { backgroundColor: theme.background }]}
    />
  )
}

function WhiteboardView({ scene, title }: { scene: WhiteboardScene; title: string }) {
  const theme = useTheme()
  const scheme = useScheme()
  const drawing = drawWhiteboard(scene)
  if (drawing === null) return <EmptyState icon="Flow" title={copy("mobile_whiteboard_empty")} />
  return (
    <WebView
      testID="artifact-whiteboard"
      accessibilityLabel={title}
      source={{ html: whiteboardHtml(drawing, scheme) }}
      originWhitelist={["*"]}
      javaScriptEnabled={false}
      incognito
      style={[styles.flex, { backgroundColor: theme.background }]}
    />
  )
}

const sheetHtml = (workbook: SheetWorkbook, scheme: Scheme) => {
  const bg = scheme === "dark" ? "#121212" : "#ffffff"
  const fg = scheme === "dark" ? "#f4f4f5" : "#18181b"
  const headerBg = scheme === "dark" ? "#27272a" : "#f4f4f5"
  const border = scheme === "dark" ? "#3f3f46" : "#e4e4e7"
  const sections = workbook.tabs
    .map((tab) => {
      const { rows, columns } = tabBounds(tab)
      if (rows === 0 || columns === 0) return `<h2>${escapeText(tab.name)}</h2><p class="empty">—</p>`
      const trs: string[] = []
      for (let row = 0; row < rows; row += 1) {
        const tds: string[] = []
        for (let column = 0; column < columns; column += 1) {
          const cell = tab.cells[formatAddress(row, column)]
          const tag = row === 0 && (tab.frozenRows ?? 0) > 0 ? "th" : "td"
          tds.push(`<${tag}>${escapeText(cellDisplayText(cell))}</${tag}>`)
        }
        trs.push(`<tr>${tds.join("")}</tr>`)
      }
      return `<h2>${escapeText(tab.name)}</h2><div class="wrap"><table><tbody>${trs.join("")}</tbody></table></div>`
    })
    .join("")
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:12px 16px 24px;background:${bg};color:${fg};font:13px/1.4 -apple-system,system-ui,sans-serif}h2{font-size:13px;font-weight:600;margin:16px 0 8px}h2:first-child{margin-top:0}.wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}table{border-collapse:collapse;min-width:100%}th,td{border:1px solid ${border};padding:6px 10px;text-align:left;white-space:nowrap}th{background:${headerBg};font-weight:600}.empty{opacity:.6}</style></head><body>${sections}</body></html>`
}

function SheetReadView({ workbook, title }: { workbook: SheetWorkbook; title: string }) {
  const theme = useTheme()
  const scheme = useScheme()
  const hasCells = workbook.tabs.some((tab) => Object.keys(tab.cells).length > 0)
  if (!hasCells) return <EmptyState icon="Table" title={copy("mobile_sheet_empty")} />
  return (
    <WebView
      testID="artifact-sheet"
      accessibilityLabel={title}
      source={{ html: sheetHtml(workbook, scheme) }}
      originWhitelist={["*"]}
      javaScriptEnabled={false}
      incognito
      style={[styles.flex, { backgroundColor: theme.background }]}
    />
  )
}

function ArtifactTitle({ title, version }: { title: string; version: number | null }) {
  const theme = useTheme()
  const { width } = useWindowDimensions()
  return (
    <View style={[styles.titleRow, { maxWidth: width - TITLE_INSET }]}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.text }]}>
        {title}
      </Text>
      {version !== null && (
        <Text style={[styles.version, { color: theme.textMuted }]}>
          {copy("mobile_artifact_card_version", { version: String(version) })}
        </Text>
      )}
    </View>
  )
}

function Loading() {
  const theme = useTheme()
  return (
    <View style={styles.centered}>
      <ActivityIndicator color={theme.textMuted} accessibilityLabel={copy("mobile_artifact_loading")} />
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center" },
  banner: { paddingHorizontal: 16, paddingVertical: 8 },
  titleRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    alignSelf: Platform.OS === "ios" ? "center" : "flex-start",
  },
  title: { flexShrink: 1, fontSize: 16, fontWeight: "600" },
  version: { fontSize: 13, fontVariant: ["tabular-nums"] },
})
