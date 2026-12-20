import { DEFAULT_RELAY_SERVICE_URL } from "../../remote/relay.ts"

export const MACHINE_PORT = 48081

export const DEV_PACKAGE_PATH = "/tmp/hinacode-dev.tgz"

export type MachineRelay =
  | { readonly mode: "off" }
  | { readonly mode: "relay"; readonly serviceUrl?: string | undefined }

export interface MachineScriptOptions {
  readonly devPackage: boolean
  readonly relay: MachineRelay
  readonly machineName?: string | undefined
}

const MAX_MACHINE_NAME_LENGTH = 64

const systemdEnv = (key: string, value: string) => {
  const sanitized = value.replace(/[\r\n\0]/g, "").trim()
  if (sanitized === "") return ""
  const escaped = sanitized.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")
  return `Environment="${key}=${escaped}"\n`
}

const unit = ({ devPackage, relay, machineName }: MachineScriptOptions) => {
  const envLines = [
    devPackage ? "Environment=HINACODE_SERVE_AUTO_UPDATE=0\n" : "",
    machineName !== undefined ? systemdEnv("HINACODE_MACHINE_NAME", machineName.slice(0, MAX_MACHINE_NAME_LENGTH)) : "",
    relay.mode === "relay" && relay.serviceUrl !== undefined && relay.serviceUrl !== DEFAULT_RELAY_SERVICE_URL
      ? systemdEnv("HINACODE_RELAY_URL", relay.serviceUrl)
      : "",
  ].join("")
  const relayFlag = relay.mode === "relay" ? " --relay" : ""
  return `[Unit]
Description=HinaCode cloud
After=network-online.target
Wants=network-online.target

[Service]
User=user
WorkingDirectory=/home/user
${envLines}ExecStart=/bin/bash -lc "exec hinacode serve --host 127.0.0.1 --port ${MACHINE_PORT}${relayFlag}"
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
    : `if ! command -v hinacode >/dev/null; then
  npm install -g hinacode --allow-scripts=node-pty >&2
fi
restart=0`

export const machineScript = (options: MachineScriptOptions) => `set -eu
${install(options.devPackage)}
unit_tmp=$(mktemp)
cat <<'UNIT' > "$unit_tmp"
${unit(options)}UNIT
if ! sudo cmp -s "$unit_tmp" /etc/systemd/system/hinacode.service; then
  sudo install -m 644 "$unit_tmp" /etc/systemd/system/hinacode.service
  restart=1
fi
rm -f "$unit_tmp"
sudo systemctl daemon-reload
sudo systemctl enable --now hinacode >&2
if [ "$restart" = 1 ]; then sudo systemctl restart hinacode >&2; fi
for attempt in $(seq 1 60); do
  if ss -Hltn "sport = :${MACHINE_PORT}" | grep -q "127.0.0.1:${MACHINE_PORT}" && pairing=$(hinacode pair 2>/dev/null); then
    printf '%s\\n' "$pairing"
    exit 0
  fi
  sleep 1
done
echo "hinacode serve did not start" >&2
sudo journalctl -u hinacode -n 20 --no-pager | sed -E 's/(token|secret)=[^&[:space:]]+/\\1=REDACTED/g' >&2
exit 1
`
