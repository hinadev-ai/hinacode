import { cn } from "cn"
import {
  createContext,
  Fragment,
  isValidElement,
  type ComponentProps,
  type ReactNode,
  Suspense,
  use,
  useId,
  useState,
} from "react"
import ReactMarkdown, { type Components, defaultUrlTransform, type ExtraProps } from "react-markdown"
import remarkGfm from "remark-gfm"
import { externalImageUrl, githubAssetUrl } from "../../shared/channels.ts"
import { PENDING_LINK_HREF, splitStreamingBlocks, stabilizeStreamingTail } from "../../shared/streamingMarkdown.ts"
import { useTheme } from "../lib/appearance.ts"
import { useOpenThreadEnvironment } from "../lib/environments.ts"
import { parseFileLink } from "../lib/fileLinks.ts"
import { imageSource, imageSrcSet } from "../lib/imageSource.ts"
import type { RehypeEmbeddedHtml } from "../lib/embeddedHtml.ts"
import {
  mayContainEmbeddedHtml,
  remarkUnknownTagsAsText,
  segmentServiceBlocks,
  type MarkdownSegment,
  type ServiceBadge,
} from "../lib/htmlInMarkdown.ts"
import { remarkHeadingLevels } from "../lib/remarkHeadingLevels.ts"
import { remarkKbd } from "../lib/remarkKbd.ts"
import { remarkMentions } from "../lib/remarkMentions.ts"
import { remarkPullRequests } from "../lib/remarkPullRequests.ts"
import { rehypeScopeIds } from "../lib/rehypeScopeIds.ts"
import { useClientSettings } from "../lib/settings.ts"
import { useThreadRepository } from "../lib/threadRepository.ts"
import { ThreadFolder } from "../lib/threadRoot.ts"
import { m } from "../paraglide/messages.js"
import { CopyButton } from "./CopyButton.tsx"
import { FindPartContext, Highlighted, rehypeFindMarks, useFindPattern } from "./FindHighlight.tsx"
import { HighlightedCode } from "./HighlightedCode.tsx"
import { Mention } from "./Mention.tsx"
import { MentionThread } from "./MentionThread.ts"
import { type DiagramFailure, MermaidDiagram } from "./MermaidDiagram.tsx"
import { useTranscriptFiles } from "./transcriptFiles.ts"
import { isWebUrl, PullRequestReference, WebLink } from "./WebLink.tsx"
import { resourceSrcSet, resourceUrl } from "../lib/resourceUrl.ts"

const bareGitHubAsset = (paragraph: ExtraProps["node"]) => {
  const [link, ...rest] = paragraph?.children ?? []
  if (rest.length > 0 || link?.type !== "element" || link.tagName !== "a") return null
  const [text] = link.children
  const href = link.properties["href"]
  return text?.type === "text" && text.value === href ? githubAssetUrl(href) : null
}

const BaseUrl = createContext<string | null>(null)

const pixelSize = (value: unknown) => {
  const parsed =
    typeof value === "string" || typeof value === "number" ? Number.parseInt(String(value), 10) : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function MarkdownImage({
  src,
  srcSet,
  alt,
  width,
  height,
}: {
  src: string | undefined
  srcSet?: string
  alt: string
  width?: unknown
  height?: unknown
}) {
  const environment = useOpenThreadEnvironment()
  const baseUrl = use(BaseUrl)
  const root = use(ThreadFolder)
  const context = { environment, baseUrl, root }
  const styledWidth = pixelSize(width)
  const styledHeight = styledWidth === undefined ? pixelSize(height) : undefined
  return (
    <img
      src={src === undefined ? undefined : resourceUrl(imageSource(src, context))}
      srcSet={srcSet === undefined ? undefined : resourceSrcSet(imageSrcSet(srcSet, context))}
      alt={alt}
      loading="lazy"
      width={styledWidth}
      height={pixelSize(height)}
      style={{
        ...(styledWidth === undefined ? {} : { width: styledWidth }),
        ...(styledHeight === undefined ? {} : { height: styledHeight }),
      }}
      className="inline-block max-h-[min(32rem,60vh)] w-auto max-w-[min(100%,40rem)] rounded-md object-contain"
    />
  )
}

function ThemedSource({ media, srcSet, sizes }: { media?: string; srcSet?: string; sizes?: string }) {
  const { theme } = useClientSettings().appearance
  const { scheme } = useTheme(theme)
  const environment = useOpenThreadEnvironment()
  const baseUrl = use(BaseUrl)
  const root = use(ThreadFolder)
  const wanted = /prefers-color-scheme:\s*(dark|light)/i.exec(media ?? "")?.[1]?.toLowerCase()
  if (wanted !== undefined && wanted !== scheme) return null
  return (
    <source
      media={media}
      srcSet={srcSet === undefined ? undefined : resourceSrcSet(imageSrcSet(srcSet, { environment, baseUrl, root }))}
      sizes={sizes}
    />
  )
}

const keepLinkTargets = (url: string, key: string) => (key === "href" ? url : defaultUrlTransform(url))

function MarkdownLink({ href, children }: { href: string | undefined; children: ReactNode }) {
  const files = useTranscriptFiles()
  if (isWebUrl(href)) return <WebLink href={href}>{children}</WebLink>
  const safeHref = href === undefined ? undefined : defaultUrlTransform(href)
  const file = files !== null && href !== undefined ? parseFileLink(href, files.folder) : null
  if (files === null || file === null) {
    return (
      <a href={safeHref} target="_blank" rel="noreferrer">
        {children}
      </a>
    )
  }
  return (
    <a
      href={safeHref}
      onClick={(event) => {
        event.preventDefault()
        files.open(file)
      }}
    >
      {children}
    </a>
  )
}

const isShortCell = (children: ReactNode) => typeof children === "string" && children.length <= 20

const components: Components = {
  p: ({ children, node }) => {
    const asset = bareGitHubAsset(node)
    return asset ? <GitHubAttachment src={resourceUrl(asset)} /> : <p>{children}</p>
  },
  img: ({ src, srcSet, alt, width, height }) => (
    <MarkdownImage
      src={typeof src === "string" ? src : undefined}
      srcSet={typeof srcSet === "string" ? srcSet : undefined}
      alt={alt ?? ""}
      width={width}
      height={height}
    />
  ),
  source: ({ media, srcSet, sizes }) => (
    <ThemedSource
      media={typeof media === "string" ? media : undefined}
      srcSet={typeof srcSet === "string" ? srcSet : undefined}
      sizes={typeof sizes === "string" ? sizes : undefined}
    />
  ),
  a: ({ node: _node, children, href, ...props }) =>
    href === undefined || href.startsWith("#") ? (
      <a {...props} href={href}>
        {children}
      </a>
    ) : (
      <MarkdownLink href={href}>{children}</MarkdownLink>
    ),
  input: ({ type, checked }) => (
    <input
      type={type}
      checked={checked}
      disabled
      aria-label={checked ? m.markdown_task_done() : m.markdown_task_open()}
      className="mr-[0.5em] translate-y-px accent-primary"
    />
  ),
  pre: ({ children }) => {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return <pre>{children}</pre>
    const language = /language-(\S+)/.exec(children.props.className ?? "")?.[1]
    const code = String(children.props.children ?? "").replace(/\n$/, "")
    return language === "mermaid" ? <MermaidFigure code={code} /> : <CodeBlock language={language} code={code} />
  },
  table: ({ children }) => (
    <div className="my-[0.75em] overflow-x-auto [&>table]:my-0">
      <table>{children}</table>
    </div>
  ),
  span: ({ node: _node, ...props }) => {
    const mention = props["data-mention" as keyof typeof props]
    if (typeof mention === "string") return <Mention token={mention} />
    const pullRequest = props["data-pull-request" as keyof typeof props]
    if (typeof pullRequest === "string")
      return <PullRequestReference href={pullRequest}>{props.children}</PullRequestReference>
    return <span {...props} />
  },
  td: ({ children, style }) => (
    <td style={style} className={isShortCell(children) ? "whitespace-nowrap" : undefined}>
      {children}
    </td>
  ),
}

const streamingTailComponents: Components = {
  ...components,
  a: ({ node: _node, children, href, ...props }) =>
    href === PENDING_LINK_HREF ? (
      <span className="underline decoration-current/40">{children}</span>
    ) : href === undefined || href.startsWith("#") ? (
      <a {...props} href={href}>
        {children}
      </a>
    ) : (
      <MarkdownLink href={href}>{children}</MarkdownLink>
    ),
  pre: ({ children }) => {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return <pre>{children}</pre>
    const language = /language-(\S+)/.exec(children.props.className ?? "")?.[1]
    const code = String(children.props.children ?? "").replace(/\n$/, "")
    return <CodeBlock language={language} code={code} highlight={false} />
  },
}

function ServiceBadgeLink({ badge }: { badge: ServiceBadge }) {
  const { theme } = useClientSettings().appearance
  const { scheme } = useTheme(theme)
  const src = (scheme === "dark" ? badge.darkSrc : badge.lightSrc) ?? badge.src
  return (
    <a href={badge.href} target="_blank" rel="noreferrer" className="inline-block shrink-0">
      <img
        src={resourceUrl(externalImageUrl(src) ?? src)}
        alt={badge.alt}
        loading="lazy"
        width={badge.width ?? undefined}
        height={badge.height ?? undefined}
        className="h-7 w-auto max-w-full"
      />
    </a>
  )
}

function ServiceBadges({ segment }: { segment: Extract<MarkdownSegment, { type: "badges" }> }) {
  return (
    <div className="not-prose my-[1em] border-t border-border pt-[1em]">
      <div className="flex flex-wrap items-center gap-2">
        {segment.badges.map((badge) => (
          <ServiceBadgeLink key={badge.href} badge={badge} />
        ))}
      </div>
      {segment.note !== null && segment.note !== "" && (
        <p className="mt-1.5 text-xs text-muted-foreground">{segment.note}</p>
      )}
    </div>
  )
}

type RemarkPlugins = ComponentProps<typeof ReactMarkdown>["remarkPlugins"]
type RehypePlugins = ComponentProps<typeof ReactMarkdown>["rehypePlugins"]

interface MarkdownSegmentsProps {
  readonly segments: ReadonlyArray<MarkdownSegment>
  readonly remarkPlugins: RemarkPlugins
  readonly rehypePlugins: RehypePlugins
}

function MarkdownSegments({ segments, remarkPlugins, rehypePlugins }: MarkdownSegmentsProps) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.type === "badges" ? (
          <ServiceBadges key={index} segment={segment} />
        ) : (
          <ReactMarkdown
            key={index}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            remarkRehypeOptions={{ clobberPrefix: "" }}
            components={components}
            urlTransform={keepLinkTargets}
          >
            {segment.text}
          </ReactMarkdown>
        ),
      )}
    </>
  )
}

let embeddedHtml: Promise<RehypeEmbeddedHtml | null> | undefined

const loadEmbeddedHtml = () => {
  if (embeddedHtml === undefined) {
    embeddedHtml = import("../lib/embeddedHtml.ts").then((loaded) => loaded.rehypeEmbeddedHtml).catch(() => null)
  }
  return embeddedHtml
}

function EmbeddedMarkdownSegments({
  segments,
  remarkPlugins,
  rehypePlugins,
}: {
  segments: ReadonlyArray<MarkdownSegment>
  remarkPlugins: RemarkPlugins
  rehypePlugins: NonNullable<RehypePlugins>
}) {
  const rehypeEmbeddedHtml = use(loadEmbeddedHtml())
  return (
    <MarkdownSegments
      segments={segments}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypeEmbeddedHtml === null ? rehypePlugins : [rehypeEmbeddedHtml, ...rehypePlugins]}
    />
  )
}

function MarkdownBlock({
  text,
  remarkPlugins,
  rehypePlugins,
  streamingTail,
}: {
  text: string
  remarkPlugins: RemarkPlugins
  rehypePlugins: NonNullable<RehypePlugins>
  streamingTail: boolean
}) {
  if (streamingTail) {
    return (
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        remarkRehypeOptions={{ clobberPrefix: "" }}
        components={streamingTailComponents}
        urlTransform={keepLinkTargets}
      >
        {text}
      </ReactMarkdown>
    )
  }
  const segments = segmentServiceBlocks(text)
  const needsEmbeddedHtml = segments.some(
    (segment) => segment.type === "markdown" && mayContainEmbeddedHtml(segment.text),
  )
  const plain = <MarkdownSegments segments={segments} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} />
  return needsEmbeddedHtml ? (
    <Suspense fallback={plain}>
      <EmbeddedMarkdownSegments segments={segments} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} />
    </Suspense>
  ) : (
    plain
  )
}

function useRemarkPlugins(shallowestHeading: number | undefined): RemarkPlugins {
  const repository = useThreadRepository()
  const inTranscript = use(MentionThread) !== null
  return [
    remarkGfm,
    remarkKbd,
    remarkUnknownTagsAsText,
    ...(repository ? [remarkPullRequests(repository)] : []),
    ...(inTranscript ? [remarkMentions, remarkHeadingLevels(shallowestHeading)] : []),
  ]
}

function SettledBlocks({
  blocks,
  remarkPlugins,
  rehypePlugins,
}: {
  blocks: ReadonlyArray<string>
  remarkPlugins: RemarkPlugins
  rehypePlugins: NonNullable<RehypePlugins>
}) {
  return (
    <>
      {blocks.map((block, index) => (
        <Fragment key={index}>
          {index > 0 && "\n"}
          <MarkdownBlock
            text={block}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            streamingTail={false}
          />
        </Fragment>
      ))}
    </>
  )
}

export function Markdown({
  text,
  baseUrl = null,
  className,
  quotable = false,
  streaming = false,
}: {
  text: string
  baseUrl?: string | null
  className?: string
  quotable?: boolean
  streaming?: boolean
}) {
  const [streamed] = useState(streaming)
  const pattern = useFindPattern()
  const part = use(FindPartContext)
  const scopeId = useId()
  const rehypePlugins = [rehypeScopeIds(`${scopeId}-`), ...(pattern === null ? [] : [rehypeFindMarks(pattern, part)])]
  const useSplit = streamed || streaming
  const split = useSplit ? splitStreamingBlocks(text) : null
  const remarkPlugins = useRemarkPlugins(split?.shallowestHeading)
  const tailText = split === null ? text : streaming ? stabilizeStreamingTail(split.tail) : split.tail
  return (
    <BaseUrl value={baseUrl}>
      <div data-reply-quote-source={quotable ? "" : undefined} className={cn("prose-hina prose max-w-none", className)}>
        {split === null ? (
          <MarkdownBlock
            text={text}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            streamingTail={false}
          />
        ) : (
          <>
            <SettledBlocks blocks={split.settled} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} />
            {tailText !== "" && (
              <Fragment key={split.settled.length}>
                {split.settled.length > 0 && "\n"}
                <MarkdownBlock
                  text={tailText}
                  remarkPlugins={remarkPlugins}
                  rehypePlugins={rehypePlugins}
                  streamingTail={streaming}
                />
              </Fragment>
            )}
          </>
        )}
      </div>
    </BaseUrl>
  )
}

function GitHubAttachment({ src }: { src: string }) {
  const [isImage, setIsImage] = useState(false)
  const className = "my-2 block max-h-96 max-w-full rounded-md border border-border"
  return isImage ? (
    <img src={src} alt={m.markdown_attachment()} loading="lazy" className={className} />
  ) : (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- GitHub attachments carry no caption track.
    <video
      src={src}
      controls
      preload="metadata"
      aria-label={m.markdown_attachment()}
      onError={() => setIsImage(true)}
      className={className}
    />
  )
}

function CodeFigure({ label, code, children }: { label?: string; code: string; children: ReactNode }) {
  return (
    <figure className="not-prose my-[0.75em] overflow-hidden rounded-[0.25em] bg-muted">
      <figcaption className="flex h-8 items-center justify-between pr-1 pl-[0.8em] select-none">
        <span className="truncate font-mono text-xs text-muted-foreground">{label}</span>
        <CopyButton value={code} label={m.markdown_copy_code()} />
      </figcaption>
      {children}
    </figure>
  )
}

function CodeBlock({
  language,
  code,
  highlight = true,
}: {
  language: string | undefined
  code: string
  highlight?: boolean
}) {
  return (
    <CodeFigure label={language} code={code}>
      <pre className="overflow-x-auto px-[0.8em] pb-[0.6em] font-mono text-[0.91em]">
        <code>{highlight ? <HighlightedCode code={code} language={language} /> : <Highlighted text={code} />}</code>
      </pre>
    </CodeFigure>
  )
}

const failedInTranscript: DiagramFailure = (_message, code) => (
  <>
    <p className="px-3 pt-2 text-xs text-muted-foreground">{m.markdown_diagram_failed()}</p>
    <pre className="overflow-x-auto p-3 font-mono text-xs">
      <code>{code}</code>
    </pre>
  </>
)

function MermaidFigure({ code }: { code: string }) {
  return (
    <CodeFigure label="mermaid" code={code}>
      <MermaidDiagram code={code} className="p-3" failed={failedInTranscript} />
    </CodeFigure>
  )
}
