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
import { rehypeFreshText } from "../lib/rehypeFreshText.ts"
import { rehypeScopeIds } from "../lib/rehypeScopeIds.ts"
import { MessageUiScope } from "../lib/messageUi.ts"
import { useClientSettings } from "../lib/settings.ts"
import { useThreadRepository } from "../lib/threadRepository.ts"
import { ThreadFolder } from "../lib/threadRoot.ts"
import { type Arrival, fadeInSince, NO_ARRIVALS, useArrivals } from "../lib/useArrivals.ts"
import { m } from "../paraglide/messages.js"
import { CopyButton } from "./CopyButton.tsx"
import { FindPartContext, Highlighted, rehypeFindMarks, useFindPattern } from "./FindHighlight.tsx"
import { HighlightedCode } from "./HighlightedCode.tsx"
import { Mention } from "./Mention.tsx"
import { MentionThread } from "./MentionThread.ts"
import { MessageUi } from "./messageUi/MessageUi.tsx"
import { type DiagramFailure, MermaidDiagram } from "./MermaidDiagram.tsx"
import { useTranscriptFiles } from "./transcriptFiles.ts"
import { isWebUrl, PullRequestReference, WebLink } from "./WebLink.tsx"
import { resourceSrcSet, resourceUrl } from "../lib/resourceUrl.ts"

const bareGitHubAsset = (paragraph: ExtraProps["node"]) => {
  const [only, ...rest] = paragraph?.children ?? []
  const link = only?.type === "element" && "dataFresh" in only.properties ? only.children[0] : only
  if (rest.length > 0 || link?.type !== "element" || link.tagName !== "a") return null
  const [text] = link.children
  const href = link.properties["href"]
  return text?.type === "text" && text.value === href ? githubAssetUrl(href) : null
}

const BaseUrl = createContext<string | null>(null)

const UI_LANGUAGE = "ui"

const uiSourceOf = (block: string) => {
  const opening = /^(`{3,}|~{3,})ui[ \t]*(?:\n|$)/.exec(block)
  const fence = opening?.[1]
  if (opening === null || fence === undefined) return null
  const body = block.slice(opening[0].length)
  const closing = new RegExp(`(?:^|\\n) {0,3}${fence}${fence[0]}*[ \\t]*(?:\\n|$)`).exec(body)
  if (closing === null) return body
  return body.slice(closing.index + closing[0].length).trim() === "" ? body.slice(0, closing.index) : null
}

const BlockPlace = createContext({ offset: 0, growing: false })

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

const freshRef = (props: object) => {
  const at = "data-fresh" in props ? props["data-fresh"] : undefined
  return typeof at === "string" ? fadeInSince(Number(at)) : undefined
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
    href === PENDING_LINK_HREF ? (
      <span className="underline decoration-current/40">{children}</span>
    ) : href === undefined || href.startsWith("#") ? (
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
  pre: ({ children, node }) => {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return <pre>{children}</pre>
    const language = /language-(\S+)/.exec(children.props.className ?? "")?.[1]
    const code = String(children.props.children ?? "").replace(/\n$/, "")
    if (language === UI_LANGUAGE) return <UiFence code={code} start={node?.position?.start.offset ?? 0} />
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
    return <span ref={freshRef(props)} {...props} />
  },
  td: ({ node: _node, children, ...props }) => (
    <td ref={freshRef(props)} {...props} className={isShortCell(children) ? "whitespace-nowrap" : undefined}>
      {children}
    </td>
  ),
  th: ({ node: _node, ...props }) => <th ref={freshRef(props)} {...props} />,
}

const streamingTailComponents: Components = {
  ...components,
  pre: ({ children, node }) => {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return <pre>{children}</pre>
    const language = /language-(\S+)/.exec(children.props.className ?? "")?.[1]
    const code = String(children.props.children ?? "").replace(/\n$/, "")
    if (language === UI_LANGUAGE) return <UiFence code={code} start={node?.position?.start.offset ?? 0} />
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
  readonly components?: Components
}

function MarkdownSegments({
  segments,
  remarkPlugins,
  rehypePlugins,
  components: elements = components,
}: MarkdownSegmentsProps) {
  const { offset, growing } = use(BlockPlace)
  return (
    <>
      {segments.map((segment, index) =>
        segment.type === "badges" ? (
          <ServiceBadges key={index} segment={segment} />
        ) : (
          <BlockPlace key={index} value={{ offset: offset + segment.offset, growing }}>
            <ReactMarkdown
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
              remarkRehypeOptions={{ clobberPrefix: "" }}
              components={elements}
              urlTransform={keepLinkTargets}
            >
              {segment.text}
            </ReactMarkdown>
          </BlockPlace>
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
  growing,
  offset,
  arrivals,
}: {
  text: string
  remarkPlugins: RemarkPlugins
  rehypePlugins: NonNullable<RehypePlugins>
  growing: boolean
  offset: number
  arrivals: ReadonlyArray<Arrival>
}) {
  const ui = use(MessageUiScope) === null ? null : uiSourceOf(text)
  if (ui !== null) return <UiFence code={ui} start={0} />
  const segments: ReadonlyArray<MarkdownSegment> = growing
    ? [{ type: "markdown", text: stabilizeStreamingTail(text), offset: 0 }]
    : segmentServiceBlocks(text)
  const needsEmbeddedHtml =
    !growing && segments.some((segment) => segment.type === "markdown" && mayContainEmbeddedHtml(segment.text))
  if (needsEmbeddedHtml) {
    return (
      <Suspense
        fallback={<MarkdownSegments segments={segments} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} />}
      >
        <EmbeddedMarkdownSegments segments={segments} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} />
      </Suspense>
    )
  }
  return (
    <MarkdownSegments
      segments={segments}
      remarkPlugins={remarkPlugins}
      rehypePlugins={arrivals.length === 0 ? rehypePlugins : [...rehypePlugins, rehypeFreshText(arrivals, offset)]}
      components={growing ? streamingTailComponents : components}
    />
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

const locateBlocks = (text: string, blocks: ReadonlyArray<string>) => {
  let end = 0
  return blocks.map((block) => {
    const offset = text.indexOf(block, end)
    end = offset + block.length
    return { block, offset, end }
  })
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
  const split = streamed || streaming ? splitStreamingBlocks(text) : null
  const blocks = split === null ? [text] : [...split.settled, split.tail].filter((block) => block !== "")
  const arrivals = useArrivals(text, split !== null)
  const firstFresh = arrivals[0]?.offset ?? text.length
  const remarkPlugins = useRemarkPlugins(split?.shallowestHeading)
  return (
    <BaseUrl value={baseUrl}>
      <div data-reply-quote-source={quotable ? "" : undefined} className={cn("prose-hina prose max-w-none", className)}>
        {locateBlocks(text, blocks).map(({ block, offset, end }, index) => (
          <Fragment key={index}>
            {index > 0 && "\n"}
            <BlockPlace value={{ offset, growing: streaming && index === blocks.length - 1 }}>
              <MarkdownBlock
                text={block}
                remarkPlugins={remarkPlugins}
                rehypePlugins={rehypePlugins}
                growing={streaming && index === blocks.length - 1}
                offset={offset}
                arrivals={end > firstFresh ? arrivals : NO_ARRIVALS}
              />
            </BlockPlace>
          </Fragment>
        ))}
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

function UiFence({ code, start }: { code: string; start: number }) {
  const scope = use(MessageUiScope)
  const { offset, growing } = use(BlockPlace)
  const source = <CodeBlock language={UI_LANGUAGE} code={code} highlight={!growing} />
  return scope === null ? (
    source
  ) : (
    <MessageUi source={code} offset={offset + start} complete={!growing} scope={scope} fallback={source} />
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
