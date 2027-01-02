import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { toast } from "sonner"
import { ArrowUpRightIcon, CopyIcon, GlobeIcon } from "@hinacode/icons"
import type { Artifact } from "../../../shared/artifact.ts"
import type { ShareLink } from "../../../shared/artifactShare.ts"
import { useArtifactTheme } from "../../lib/artifactTheme.ts"
import { artifactShare, artifactSnapshot } from "../../lib/artifactSnapshot.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { formatRelativeTime } from "../../lib/relativeTime.ts"
import {
  callPromise,
  publishShareAtom,
  relayAccountAtom,
  shareLinkAtom,
  signInRelayAtom,
  stopSharingAtom,
} from "../../lib/rpc.ts"
import { useNow } from "../../lib/useNow.ts"
import { m } from "../../paraglide/messages.js"
import { getLocale } from "../../paraglide/runtime.js"
import { Button } from "../ui/button.tsx"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover.tsx"

export function ArtifactSharePopover({ artifact }: { artifact: Artifact }) {
  const theme = useArtifactTheme()
  const signedIn = AsyncResult.getOrElse(useAtomValue(relayAccountAtom), () => null)?.state === "signedIn"

  const openInBrowser = async () => {
    try {
      await callPromise("artifacts.openSnapshot", await artifactSnapshot(artifact, theme))
    } catch (cause) {
      toast.error(m.artifacts_open_in_browser_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={m.artifacts_share()} title={m.artifacts_share()} />}
      >
        <GlobeIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-4">
        <section className="flex flex-col gap-2">
          <PopoverHeader>
            <PopoverTitle>{m.artifacts_open_in_browser()}</PopoverTitle>
            <PopoverDescription>{m.artifacts_open_in_browser_body()}</PopoverDescription>
          </PopoverHeader>
          <Button variant="outline" size="sm" className="self-start" action={openInBrowser}>
            <ArrowUpRightIcon aria-hidden />
            {m.artifacts_open_in_browser()}
          </Button>
        </section>
        <section className="flex flex-col gap-2">
          <PopoverHeader>
            <h3 className="font-medium">{m.artifacts_public_link()}</h3>
            <p className="text-muted-foreground">{m.artifacts_public_link_body()}</p>
          </PopoverHeader>
          {signedIn ? <PublicLinkControls artifact={artifact} theme={theme} /> : <SignInToShare />}
        </section>
      </PopoverContent>
    </Popover>
  )
}

function SignInToShare() {
  const signIn = useAtomSet(signInRelayAtom, { mode: "promise" })
  const login = async () => {
    try {
      await signIn()
    } catch (cause) {
      toast.error(m.account_sign_in_failed({ message: errorMessage(cause) }))
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground">{m.artifacts_public_link_sign_in()}</p>
      <p className="text-xs text-muted-foreground">{m.relay_exposes_routines()}</p>
      <Button variant="outline" size="sm" className="self-start" action={login}>
        {m.environment_relay_sign_in()}
      </Button>
    </div>
  )
}

function PublicLinkControls({ artifact, theme }: { artifact: Artifact; theme: string }) {
  const result = useAtomValue(shareLinkAtom(artifact.id))
  const refresh = useAtomRefresh(shareLinkAtom(artifact.id))
  const publishShare = useAtomSet(publishShareAtom(artifact.id), { mode: "promise" })
  const stopSharing = useAtomSet(stopSharingAtom(artifact.id), { mode: "promise" })

  const publish = async () => {
    try {
      const published = await publishShare(await artifactShare(artifact, theme))
      await navigator.clipboard.writeText(published.url)
      toast(m.artifacts_public_link_copied())
    } catch (cause) {
      toast.error(m.artifacts_public_link_failed({ message: errorMessage(cause) }))
    }
  }

  const stop = async () => {
    try {
      await stopSharing()
      toast(m.artifacts_public_link_stopped())
    } catch (cause) {
      toast.error(m.artifacts_public_link_failed({ message: errorMessage(cause) }))
    }
  }

  const failed = (message: string) => (
    <div role="alert" className="flex items-center gap-2">
      <p className="min-w-0 flex-1 wrap-anywhere text-destructive">{message}</p>
      <Button variant="outline" size="xs" onClick={refresh}>
        {m.sidebar_retry()}
      </Button>
    </div>
  )

  return AsyncResult.builder(result)
    .onInitial(() => <p className="text-muted-foreground">{m.artifacts_public_link_loading()}</p>)
    .onSuccess((link) =>
      link === null ? (
        <Button size="sm" className="self-start" action={publish}>
          {m.artifacts_public_link_create()}
        </Button>
      ) : (
        <PublishedLink link={link} publish={publish} stop={stop} />
      ),
    )
    .onError((error) => failed(errorMessage(error)))
    .orElse(() => failed(""))
}

function PublishedLink({
  link,
  publish,
  stop,
}: {
  link: ShareLink
  publish: () => Promise<void>
  stop: () => Promise<void>
}) {
  const now = useNow()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <input
          readOnly
          value={link.url}
          aria-label={m.artifacts_public_link()}
          onFocus={(event) => event.currentTarget.select()}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.artifacts_public_link_copy()}
          title={m.artifacts_public_link_copy()}
          action={async () => {
            await navigator.clipboard.writeText(link.url)
            toast(m.common_copied())
          }}
        >
          <CopyIcon aria-hidden />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {m.artifacts_public_link_updated({ time: formatRelativeTime(link.updatedAt, now, getLocale()) })}
      </p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" action={publish}>
          {m.artifacts_public_link_update()}
        </Button>
        <Button variant="ghost" size="sm" className="text-destructive" action={stop}>
          {m.artifacts_public_link_stop()}
        </Button>
      </div>
    </div>
  )
}
