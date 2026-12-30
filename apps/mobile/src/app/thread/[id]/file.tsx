import type { FsFileContent, Thread } from "@shared/domain.ts"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Stack, useLocalSearchParams } from "expo-router"
import type { ReactNode } from "react"
import { ScrollView, StyleSheet, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { SvgXml } from "react-native-svg"
import { BlockedFile, DownloadedFile, OtherAppFile } from "@/components/downloaded-file"
import { BinaryFile, FileTitle, ImageContent, MarkdownContent, TextContent } from "@/components/file-viewers"
import { Failure, Loading } from "@/components/files"
import { EmptyState } from "@/components/ui"
import { VideoPlayer } from "@/components/video-player"
import { useThreadServer } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { basename, fileKind, isWebPage, svgAspectRatio } from "@/lib/file-kinds"
import type { FileSource } from "@/lib/open-file"
import { asLoaded, rpcFamily } from "@/lib/remote"
import { useThreadRoot, useThreads } from "@/stores/threads"

type Params = { id: string; path: string; line?: string }

export default function FileScreen() {
  const theme = useTheme()
  const { id, path, line } = useLocalSearchParams<Params>()
  const thread = useThreads((state) => state.byId[id])
  const loaded = useThreads((state) => state.status === "ready")
  const target = line === undefined ? null : Number.parseInt(line, 10)
  return (
    <SafeAreaView edges={["bottom"]} style={[styles.flex, { backgroundColor: theme.background }]}>
      <Stack.Screen options={{ title: basename(path), headerTitle: () => <FileTitle path={path} /> }} />
      {thread !== undefined ? (
        <FileBody
          thread={thread}
          path={path}
          line={target !== null && Number.isFinite(target) && target > 0 ? target : null}
        />
      ) : loaded ? (
        <EmptyState icon="Question" title={copy("mobile_files_thread_missing")} />
      ) : (
        <Loading label={copy("mobile_files_loading_thread")} />
      )}
    </SafeAreaView>
  )
}

function FileBody({ thread, path, line }: { thread: Thread; path: string; line: number | null }) {
  const root = useThreadRoot(thread)
  const server = useThreadServer(thread.id)
  if (root === null || server === undefined) return <Loading label={copy("mobile_files_finding_workspace")} />
  const source: FileSource = { type: "project", server: server.id, root, path }
  const name = basename(path)
  const other = <DownloadedFile source={source}>{(file) => <OtherAppFile file={file} name={name} />}</DownloadedFile>
  switch (fileKind(path)) {
    case "image":
      return (
        <DownloadedFile source={source}>
          {(file) => (
            <ImageContent key={file.uri} uri={file.uri} name={name} fallback={<OtherAppFile file={file} name={name} />} />
          )}
        </DownloadedFile>
      )
    case "video":
      return (
        <DownloadedFile source={source}>
          {(file) => <VideoPlayer key={file.uri} uri={file.uri} label={copy("mobile_files_video_label", { name })} />}
        </DownloadedFile>
      )
    case "document":
      return other
    case "blocked":
      return <BlockedFile />
    case "svg":
      return <SvgFile root={root} path={path} />
    case "markdown":
    case "text":
      return (
        <WithText root={root} path={path}>
          {(file) =>
            fileKind(path) === "markdown" && !file.binary && file.content !== "" ? (
              <MarkdownContent file={file} root={root} path={path} line={line} threadId={thread.id} />
            ) : (
              <TextContent file={file} path={path} line={line} binary={isWebPage(path) ? <BinaryFile /> : other} />
            )
          }
        </WithText>
      )
  }
}

const fileText = rpcFamily("fs.read")

function WithText({
  root,
  path,
  children,
}: {
  root: string
  path: string
  children: (file: FsFileContent) => ReactNode
}) {
  const text = fileText({ root, path })
  const result = asLoaded(useAtomValue(text))
  const retry = useAtomRefresh(text)
  if (result === null) return <Loading label={copy("mobile_files_loading_file")} />
  if ("error" in result) return <Failure message={result.error} onRetry={retry} />
  return children(result.value)
}

function SvgFile({ root, path }: { root: string; path: string }) {
  const theme = useTheme()
  return (
    <WithText root={root} path={path}>
      {(file) => (
        <ScrollView maximumZoomScale={4} minimumZoomScale={1} contentContainerStyle={styles.media} style={styles.flex}>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={copy("mobile_files_image_label", { name: basename(path) })}
            style={[styles.image, { aspectRatio: svgAspectRatio(file.content) ?? 1, backgroundColor: theme.surface }]}
          >
            <SvgXml
              xml={file.content}
              width="100%"
              height="100%"
              onError={() => undefined}
              fallback={<EmptyState icon="Image" title={copy("mobile_files_svg_failed")} />}
            />
          </View>
        </ScrollView>
      )}
    </WithText>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  media: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  image: { width: "100%", aspectRatio: 1 },
})
