#!/bin/bash
# Runs as root inside a fresh Ubuntu container and turns it into the job image.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
cloud-init status --wait >/dev/null || true
# The browser and Electron tests need what GitHub's image has through its preinstalled Chrome.
apt-get update -q
apt-get install -qy \
  build-essential ca-certificates curl git jq python3 rsync sudo unzip xz-utils zip zstd \
  ripgrep openbox xvfb xauth dbus \
  fonts-liberation fonts-noto-color-emoji \
  libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcups2t64 libdrm2 libgbm1 libgtk-3-0t64 \
  libnotify4 libnss3 libsecret-1-0 libxkbcommon0 libxss1 libxtst6 xdg-utils
systemctl disable --now unattended-upgrades apt-daily.timer apt-daily-upgrade.timer 2>/dev/null || true

useradd --create-home --shell /bin/bash runner
echo 'runner ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/runner

release=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest)
asset=$(jq -c '.assets[] | select(.name | test("^actions-runner-linux-arm64-[0-9.]+\\.tar\\.gz$"))' <<< "$release")
curl -fsSL -o /tmp/runner.tar.gz "$(jq -r .browser_download_url <<< "$asset")"
echo "$(jq -r '.digest | ltrimstr("sha256:")' <<< "$asset")  /tmp/runner.tar.gz" | sha256sum --check
install -d -o runner -g runner /home/runner/actions-runner
sudo -u runner tar -xzf /tmp/runner.tar.gz -C /home/runner/actions-runner
/home/runner/actions-runner/bin/installdependencies.sh >/dev/null
rm /tmp/runner.tar.gz

apt-get clean
cloud-init clean --logs --machine-id
