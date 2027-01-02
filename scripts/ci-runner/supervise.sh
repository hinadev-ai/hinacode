#!/bin/bash
# launchd keeps this running on the Mac. Each slot starts a container, registers it for one job, waits for that job and deletes the container.
set -uo pipefail

repository=hinadev-ai/hinacode
label=hinacode-ci
slots=${SLOTS:?}
export LIMA_HOME="$HOME/.hinacode-ci/lima"
draining="$HOME/.hinacode-ci/draining"
rm -f "$draining"

log() { echo "$(date -u +%FT%TZ) $*"; }
# macOS has no "timeout" command, and limactl ignores SIGALRM, so this kills its whole process group.
within() {
  perl -e '
    my $seconds = shift;
    my $pid = fork;
    if (!$pid) { setpgrp(0, 0); exec @ARGV or exit 127 }
    $SIG{ALRM} = sub { kill "KILL", -$pid; exit 124 };
    alarm $seconds;
    waitpid $pid, 0;
    exit($? & 127 ? 1 : $? >> 8);' "$@"
}
container() {
  local command=(limactl shell --workdir / ci sudo /opt/ci-runner/job-container.sh "$@")
  case "$1" in
    run) "${command[@]}" ;;
    image) within 1800 "${command[@]}" ;;
    *) within 180 "${command[@]}" ;;
  esac
}
runners() { within 60 gh api --paginate "repos/$repository/actions/runners?per_page=100" --jq ".runners[] | select(.name | startswith(\"$label-\")) | $1"; }
unregister() { within 60 gh api --silent --method DELETE "repos/$repository/actions/runners/$1" 2>/dev/null; }

run_one_job() {
  local name registration id
  name="$label-$(date +%m%d%H%M%S)-$1"
  if ! container start "$name" </dev/null; then
    log "$name: no container, or it cannot upload to GitHub"
    container delete "$name" </dev/null
    return 1
  fi
  if [ -e "$draining" ]; then
    container delete "$name" </dev/null
    return 1
  fi
  if ! registration=$(within 60 gh api --method POST "repos/$repository/actions/runners/generate-jitconfig" \
    -f name="$name" -F runner_group_id=1 -f "labels[]=$label" --jq '"\(.runner.id) \(.encoded_jit_config)"'); then
    log "$name: GitHub did not register it"
    container delete "$name" </dev/null
    return 1
  fi
  id=${registration%% *}
  log "$name: waiting for a job"
  local ran=0
  container run "$name" <<< "${registration#* }" || ran=1
  unregister "$id"
  until container delete "$name" </dev/null; do sleep 30; done
  log "$name: deleted"
  return "$ran"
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

limactl list ci --format '{{.Status}}' | grep -qx Running || within 600 limactl start --tty=false ci
container delete-all </dev/null
for id in $(runners .id); do unregister "$id"; done

for n in $(seq "$slots"); do slot "$n" & done

# GitHub refuses to delete a runner that has a job, so once all are deleted no job can be interrupted.
stop_taking_jobs() {
  local ids id
  touch "$draining"
  sleep 60 # a slot that passed the check before this has registered by now
  ids=$(runners .id) || return 1
  for id in $ids; do unregister "$id" || return 1; done
}

# Without the outer VM or Incus every slot fails, so exit and let launchd start over.
missed=0
while sleep 60; do
  if within 30 limactl shell --workdir / ci sudo incus query /1.0 </dev/null >/dev/null; then
    missed=0
  else
    missed=$((missed + 1))
    log "Incus in the outer VM did not answer ($missed of 3)"
    [ "$missed" -lt 3 ] && continue
    within 60 limactl stop --force ci
    exit 1
  fi
  container delete-frozen </dev/null
  if container needs-restart </dev/null && stop_taking_jobs; then
    log "restarting the outer VM for a kernel update"
    within 180 limactl stop ci
    exit 0
  fi
  rm -f "$draining"
done
