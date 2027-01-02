import { DEFAULT_RELAY_SERVICE_URL } from "../../remote/relay.ts"
import { SANDBOX_MARKER } from "./inCloudSandbox.ts"

export const MACHINE_PORT = 48081

export const DEV_PACKAGE_PATH = "/tmp/hinacode-dev.tgz"

export type MachineRelay =
  | { readonly mode: "off" }
  | { readonly mode: "relay"; readonly serviceUrl?: string | undefined }

export interface MachineScriptOptions {
  readonly devPackage: boolean
  readonly ownState: boolean
  readonly serveHost: string | null
  readonly relay: MachineRelay
  readonly machineName?: string | undefined
}

const MAX_MACHINE_NAME_LENGTH = 64
const USER_PLACEHOLDER = "@HINACODE_USER@"

const systemdEnv = (key: string, value: string) => {
  const sanitized = value.replace(/[\r\n\0]/g, "").trim()
  if (sanitized === "") return ""
  const escaped = sanitized.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")
  return `Environment="${key}=${escaped}"\n`
}

const serveFlags = (serveHost: string | null, relay: MachineRelay) =>
  `${serveHost === null ? "" : `--host ${serveHost} `}--port ${MACHINE_PORT}${relay.mode === "relay" ? " --relay" : ""}`

const unit = ({ devPackage, serveHost, relay, machineName }: MachineScriptOptions) => {
  const envLines = [
    `Environment=${SANDBOX_MARKER}=1\n`,
    devPackage ? "Environment=HINACODE_SERVE_AUTO_UPDATE=0\n" : "",
    machineName !== undefined ? systemdEnv("HINACODE_MACHINE_NAME", machineName.slice(0, MAX_MACHINE_NAME_LENGTH)) : "",
    relay.mode === "relay" && relay.serviceUrl !== undefined && relay.serviceUrl !== DEFAULT_RELAY_SERVICE_URL
      ? systemdEnv("HINACODE_RELAY_URL", relay.serviceUrl)
      : "",
  ].join("")
  return `[Unit]
Description=HinaCode cloud
After=network-online.target
Wants=network-online.target

[Service]
User=${USER_PLACEHOLDER}
WorkingDirectory=~
${envLines}ExecStart=/bin/bash -lc "exec hinacode serve ${serveFlags(serveHost, relay)}"
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
`
}

const install = (devPackage: boolean) =>
  devPackage
    ? `npm install -g ${DEV_PACKAGE_PATH} --allow-scripts=node-pty >&2
restart=1`
    : `restart=0
if ! systemctl is-active --quiet hinacode; then
  npm install -g hinacode@latest --allow-scripts=node-pty >&2 || command -v hinacode >/dev/null
fi`

const forgetSnapshotState = `if systemctl cat hinacode >/dev/null 2>&1; then sudo systemctl stop hinacode >&2; fi
rm -rf ~/.hinacode-cloud
`

export const machineScript = (options: MachineScriptOptions) => `set -eu
${options.ownState ? forgetSnapshotState : ""}${install(options.devPackage)}
unit_tmp=$(mktemp)
cat <<'UNIT' > "$unit_tmp"
${unit(options)}UNIT
sed -i "s/${USER_PLACEHOLDER}/$(id -un)/" "$unit_tmp"
if ! sudo cmp -s "$unit_tmp" /etc/systemd/system/hinacode.service; then
  sudo install -m 644 "$unit_tmp" /etc/systemd/system/hinacode.service
  restart=1
fi
rm -f "$unit_tmp"
sudo systemctl daemon-reload
sudo systemctl enable --now hinacode >&2
if [ "$restart" = 1 ]; then sudo systemctl restart hinacode >&2; fi
for attempt in $(seq 1 60); do
  if ss -Hltn "sport = :${MACHINE_PORT}" | grep -q ":${MACHINE_PORT}" && pairing=$(hinacode pair 2>/dev/null); then
    printf '%s\\n' "$pairing"
    exit 0
  fi
  sleep 1
done
echo "hinacode serve did not start" >&2
sudo journalctl -u hinacode -n 20 --no-pager | sed -E 's/(token|secret)=[^&[:space:]]+/\\1=REDACTED/g' >&2
exit 1
`
