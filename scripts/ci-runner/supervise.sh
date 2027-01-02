#!/bin/bash
# launchd keeps this running on the Mac. Each slot starts a container, registers it for one job, waits for that job and deletes the container.
set -uo pipefail

repository=hinadev-ai/hinacode
label=hinacode-ci
slots=${SLOTS:?}
export LIMA_HOME="$HOME/.hinacode-ci/lima"

log() { echo "$(date -u +%FT%TZ) $*"; }
# macOS has no "timeout" command.
within() { perl -e 'alarm shift; exec @ARGV or exit 127' "$@"; }
container() { limactl shell --workdir / ci sudo /opt/ci-runner/job-container.sh "$@"; }
runners() { gh api --paginate "repos/$repository/actions/runners?per_page=100" --jq ".runners[] | select(.name | startswith(\"$label-\")) | $1"; }
unregister() { gh api --silent --method DELETE "repos/$repository/actions/runners/$1" 2>/dev/null; }

run_one_job() {
  local name registration id
  name="$label-$(date +%m%d%H%M%S)-$1"
  if ! container start "$name" </dev/null; then
    log "$name: no container, or it cannot upload to GitHub"
    container delete "$name" </dev/null
    return 1
  fi
  if ! registration=$(gh api --method POST "repos/$repository/actions/runners/generate-jitconfig" \
    -f name="$name" -F runner_group_id=1 -f "labels[]=$label" --jq '"\(.runner.id) \(.encoded_jit_config)"'); then
    log "$name: GitHub did not register it"
    container delete "$name" </dev/null
    return 1
  fi
  id=${registration%% *}
  log "$name: waiting for a job"
  container run "$name" <<< "${registration#* }"
  unregister "$id"
  container delete "$name" </dev/null
  log "$name: deleted"
}

slot() {
  while true; do
    if [ "$1" = 1 ] && container image-is-old </dev/null; then
      log "building a new job image"
      container image </dev/null >"$HOME/.hinacode-ci/image.log" 2>&1 || log "image build failed, see image.log"
    fi
    run_one_job "$1" || sleep 30
  done
}

limactl list ci --format '{{.Status}}' | grep -qx Running || limactl start --tty=false ci
container delete-all </dev/null
for id in $(runners .id); do unregister "$id"; done

for n in $(seq "$slots"); do slot "$n" & done

# A dead outer VM leaves every slot failing, so exit and let launchd start over.
while sleep 60; do
  within 30 limactl shell --workdir / ci true </dev/null || { log "the outer VM does not answer"; limactl stop --force ci; exit 1; }
  container delete-frozen </dev/null
  if container needs-restart </dev/null; then
    log "restarting the outer VM for a kernel update"
    limactl stop ci
    exit 0
  fi
done
