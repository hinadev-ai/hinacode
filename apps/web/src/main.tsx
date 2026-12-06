import "@/index.css"
import { createRoot } from "react-dom/client"
import { applyAppearance } from "@/lib/appearance.ts"
import { m } from "@/paraglide/messages.js"
import { useLocale } from "@/stores/locale.ts"
import type { HostRefusal } from "../../../src/shared/domain.ts"
import { encodeKey } from "../../../src/shared/noise.ts"
import type { RelayMachine } from "../../../src/shared/relayMachines.ts"
import type { TransportMessages } from "../../../src/shared/transport.ts"
import {
  chooseRelay,
  chosenRelay,
  describeFailure,
  fetchMachines,
  forgetAccount,
  type OnSignedIn,
  openSignIn,
  type RelayAccount,
  registerDeviceKey,
  storedAccount,
  withLocalNames,
} from "./account.ts"
import { connectMachines } from "./bridge.ts"
import { deviceKey } from "./keys.ts"
import { readSettings } from "./browser.ts"
import { Gate } from "./Gate.tsx"
import { serveResources } from "./resources.ts"

const refusals: Record<HostRefusal, (inputs: { name: string }) => string> = {
  refused: m.environment_refusal_refused,
  removed: m.environment_refusal_removed,
  reset: m.environment_refusal_reset,
  predates: m.environment_refusal_predates,
}

const transportMessages = (name: string): TransportMessages => ({
  notSent: m.web_transport_not_sent(),
  mayHaveRun: m.web_transport_may_have_run(),
  lostReply: m.web_transport_lost_reply(),
  disconnected: m.web_transport_disconnected(),
  notConnected: m.web_transport_not_connected(),
  refusal: (refusal) => refusals[refusal]({ name }),
  protocolMismatch: (server, client) =>
    m.web_transport_protocol_mismatch({ machine: String(server), app: String(client) }),
})

const start = async (account: RelayAccount, machines: ReadonlyArray<RelayMachine>) => {
  await registerDeviceKey(account, encodeKey(deviceKey().publicKey))
  const bridge = connectMachines({
    account,
    machines: withLocalNames(machines),
    messages: transportMessages,
    signedOut: () => location.reload(),
  })
  Object.defineProperty(window, "hinacode", { value: bridge })
  await serveResources(bridge).catch((cause: unknown) => console.error("Attachments and previews will not load", cause))
  await import("@/main.tsx")
}

type Resumed = { readonly _tag: "started" } | { readonly _tag: "signIn"; readonly error: string | null }

const resume = async (): Promise<Resumed> => {
  const account = storedAccount()
  if (account === null) return { _tag: "signIn", error: null }
  const answer = await fetchMachines(account)
  if (answer._tag === "unauthorized") {
    chooseRelay(account.serviceUrl)
    forgetAccount()
  }
  if (answer._tag !== "machines") return { _tag: "signIn", error: describeFailure(answer) }
  if (answer.machines.length === 0) return { _tag: "signIn", error: m.web_no_machines() }
  await start(account, answer.machines)
  return { _tag: "started" }
}

const settings = readSettings()
await useLocale.getState().apply(settings.locale)
applyAppearance(settings.appearance)

const resumed = await resume()
const rootElement = document.getElementById("root")
if (resumed._tag === "signIn" && rootElement !== null) {
  const gate = createRoot(rootElement)
  const signedIn: OnSignedIn = (account, machines) => {
    gate.unmount()
    void start(account, machines)
  }
  gate.render(<Gate error={resumed.error} initialAttempt={openSignIn(chosenRelay(), signedIn)} onSignedIn={signedIn} />)
}
