import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { useId, useState, useTransition } from "react"
import { RiUser3Line } from "react-icons/ri"
import { toast } from "sonner"
import type { RelayAccountStatus } from "../../shared/domain.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { relayAccountAtom, signInRelayAtom } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { RelaySignOutDialog } from "./settings/RelaySignOutDialog.tsx"
import { Button } from "./ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"

type SignedInAccount = Extract<RelayAccountStatus, { state: "signedIn" }>

const identityOf = (account: SignedInAccount | null) => account?.name ?? account?.email ?? null

export function AccountMenu() {
  const status = AsyncResult.getOrElse(useAtomValue(relayAccountAtom), () => null)
  const signIn = useAtomSet(signInRelayAtom, { mode: "promise" })
  const [signingIn, startSignIn] = useTransition()
  const [signingOut, setSigningOut] = useState(false)
  const signInId = useId()
  const exposureId = useId()
  const account = status?.state === "signedIn" ? status : null
  const identity = identityOf(account)

  const login = () =>
    startSignIn(async () => {
      try {
        await signIn()
      } catch (cause) {
        toast.error(m.account_sign_in_failed({ message: errorMessage(cause) }))
      }
    })

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              aria-label={account?.name ? `${m.account_menu_label()} ${account.name}` : m.account_menu_label()}
              className="min-w-0 shrink gap-2"
            />
          }
        >
          <AccountAvatar account={account} signingIn={signingIn} />
          <span className="truncate">{account?.name ?? m.account_menu_label()}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          {identity && (
            <DropdownMenuGroup>
              <DropdownMenuLabel className="truncate">{identity}</DropdownMenuLabel>
            </DropdownMenuGroup>
          )}
          {account === null && (
            <DropdownMenuItem
              onClick={login}
              aria-labelledby={signInId}
              aria-describedby={inBrowser() ? undefined : exposureId}
            >
              <span className="flex max-w-64 flex-col gap-0.5">
                <span id={signInId}>{signingIn ? m.account_menu_waiting() : m.account_menu_login()}</span>
                {!inBrowser() && (
                  <span id={exposureId} className="text-xs text-muted-foreground">
                    {m.relay_exposes_routines()}
                  </span>
                )}
              </span>
            </DropdownMenuItem>
          )}
          <DropdownMenuLinkItem closeOnClick render={<Link to="/settings" search={{ page: "connections" }} />}>
            {m.account_menu_connected_devices()}
          </DropdownMenuLinkItem>
          <DropdownMenuLinkItem closeOnClick render={<Link to="/settings" />}>
            {m.account_menu_settings()}
          </DropdownMenuLinkItem>
          {account && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setSigningOut(true)}>{m.account_menu_logout()}</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <RelaySignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  )
}

function AccountAvatar({ account, signingIn }: { account: SignedInAccount | null; signingIn: boolean }) {
  const identity = identityOf(account)
  return (
    <span
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-full",
        account && "border border-sidebar-border",
      )}
    >
      {account?.avatar ? (
        <img alt="" src={account.avatar} className="size-full rounded-full object-cover" />
      ) : identity ? (
        <span aria-hidden className="text-xs font-medium uppercase">
          {identity.slice(0, 1)}
        </span>
      ) : (
        <RiUser3Line aria-hidden className={cn(signingIn && "animate-pulse motion-reduce:animate-none")} />
      )}
    </span>
  )
}
