#!/bin/bash
# launchd keeps this running on the Mac. Each slot boots a VM, registers it for one job, waits for that job and deletes the VM.
set -uo pipefail

repository=hinadev-ai/hinacode
label=hinacode-ci
slots=${SLOTS:?}
export LIMA_HOME="$HOME/.hinacode-ci/lima"

log() { echo "$(date -u +%FT%TZ) $*"; }
vm() { limactl shell --workdir / ci sudo /opt/ci-runner/job-vm.sh "$@"; }
runners() { gh api --paginate "repos/$repository/actions/runners?per_page=100" --jq ".runners[] | select(.name | startswith(\"$label-\")) | $1"; }
unregister() { gh api --silent --method DELETE "repos/$repository/actions/runners/$1" 2>/dev/null; }

run_one_job() {
  local name registration id
  name="$label-$(date +%m%d%H%M%S)-$1"
  if ! vm start "$name" </dev/null; then
    log "$name: no VM, or it cannot upload to GitHub"
    vm delete "$name" </dev/null
    return 1
  fi
  if registration=$(gh api --method POST "repos/$repository/actions/runners/generate-jitconfig" \
    -f name="$name" -F runner_group_id=1 -f "labels[]=$label" --jq '"\(.runner.id) \(.encoded_jit_config)"'); then
    id=${registration%% *}
    log "$name: waiting for a job"
    vm run "$name" <<< "${registration#* }" | grep --line-buffered -E 'Running job|completed with result|rror'
    unregister "$id"
  fi
  vm delete "$name" </dev/null
  log "$name: deleted"
  [ -n "$registration" ]
}

slot() {
  while true; do
    if [ "$1" = 1 ] && vm image-is-old </dev/null; then
      log "building a new job image"
      vm image </dev/null >"$HOME/.hinacode-ci/image.log" 2>&1 || log "image build failed, see image.log"
    fi
    run_one_job "$1" || sleep 30
  done
}

limactl list ci --format '{{.Status}}' | grep -qx Running || limactl start --tty=false ci
vm delete-all </dev/null
for id in $(runners 'select(.status == "offline") | .id'); do unregister "$id"; done

for n in $(seq "$slots"); do slot "$n" & done

# A dead outer VM leaves every slot failing, so exit and let launchd start over.
while sleep 60; do
  limactl shell --workdir / ci true </dev/null || { log "the outer VM does not answer"; limactl stop --force ci; exit 1; }
done
