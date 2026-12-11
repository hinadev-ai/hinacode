import QRCode from "qrcode"
import packageJson from "../../package.json" with { type: "json" }
import type { RemotePairing } from "../shared/domain.ts"
import { pairingUrl } from "../shared/remote.ts"

const { version } = packageJson

export const pairingText = async (userData: string, pairing: RemotePairing) => {
  const phoneUrl = pairingUrl(pairing)
  const qr = await QRCode.toString(phoneUrl, { type: "terminal", small: true })
  return [
    `HinaCode cloud ${version}`,
    `data: ${userData}`,
    "",
    "Pair a phone: scan this code in the HinaCode app, or paste the URL.",
    `  ${phoneUrl}`,
    qr,
    ...(pairing.relay === null ? [] : [`Reachable from any network through ${pairing.relay}.`, ""]),
    "Pair a desktop: Settings > Connections > Add environment, with one of:",
    ...pairing.hosts.map((host) => `  ${pairingUrl({ ...pairing, hosts: [host] })}`),
    "The secret in these URLs pairs one device, then the cloud replaces it. Run `hinacode pair` to print a fresh one.",
    "Run `hinacode devices` to see the paired devices, and `hinacode devices remove` to unpair one.",
    "",
  ].join("\n")
}

export const serveOutput = async (userData: string, pairing: RemotePairing, terminal: boolean) =>
  terminal ? await pairingText(userData, pairing) : "Run `hinacode pair` to print the pairing URLs.\n"
