#!/bin/bash
# Installs or updates the CI runner for the current macOS user. Safe to run again. See docs/operations/ci-runner.md.
set -euo pipefail
cd "$(dirname "$0")"

# Incus gives each container its own CPUs, so keep SLOTS x JOB_CPUS within the 8 CPUs of lima.yaml. With more, jobs share some CPUs while others idle.
export SLOTS=${SLOTS:-2} JOB_CPUS=${JOB_CPUS:-4} JOB_MEMORY=${JOB_MEMORY:-8GiB}
home="$HOME/.hinacode-ci"
service=ai.hinacode.ci-runner
plist="$HOME/Library/LaunchAgents/$service.plist"
export LIMA_HOME="$home/lima"

command -v limactl >/dev/null || { echo "Install Lima first: brew install lima" >&2; exit 1; }
gh api repos/hinadev-ai/hinacode --jq .permissions.admin | grep -qx true || { echo "gh needs a login with admin rights on the repository" >&2; exit 1; }

launchctl bootout "gui/$UID/$service" 2>/dev/null || true
mkdir -p "$LIMA_HOME"
install -m 0755 supervise.sh "$home/supervise.sh"

limactl list --quiet | grep -qx ci || limactl create --tty=false --name ci lima.yaml
limactl list ci --format '{{.Status}}' | grep -qx Running || limactl start --tty=false ci

in_vm() { limactl shell --workdir / ci sudo "$@"; }
in_vm mkdir -p /opt/ci-runner </dev/null
for file in setup-vm.sh job-container.sh provision-image.sh job-started.sh; do
  in_vm tee "/opt/ci-runner/$file" < "$file" >/dev/null
done
in_vm chmod -R 0755 /opt/ci-runner </dev/null
in_vm /opt/ci-runner/job-container.sh delete-all </dev/null 2>/dev/null || true
in_vm env JOB_CPUS="$JOB_CPUS" JOB_MEMORY="$JOB_MEMORY" /opt/ci-runner/setup-vm.sh </dev/null
in_vm /opt/ci-runner/job-container.sh image </dev/null

cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$service</string>
  <key>ProgramArguments</key><array><string>$home/supervise.sh</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$(command -v limactl)"):/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>SLOTS</key><string>$SLOTS</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$home/supervise.log</string>
  <key>StandardErrorPath</key><string>$home/supervise.log</string>
</dict>
</plist>
PLIST
launchctl enable "gui/$UID/$service"
launchctl bootstrap "gui/$UID" "$plist"
echo "Running. Log: $home/supervise.log"
