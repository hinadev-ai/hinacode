#!/bin/bash
# Runs as root in the outer VM and manages job containers.
set -euo pipefail
cd /opt/ci-runner

delete_container() {
  for _ in 1 2 3 4 5; do
    if names=$(incus list --format csv --columns n); then
      grep -qx "$1" <<< "$names" || return 0
      incus delete --force "$1" </dev/null && return 0
    fi
    sleep 2
  done
  echo "could not delete $1" >&2
  return 1
}

wait_for_network() {
  for _ in $(seq 60); do
    incus exec "$1" -- getent hosts github.com </dev/null >/dev/null 2>&1 && return
    sleep 1
  done
  echo "$1 has no network" >&2
  return 1
}

case "$1" in
  # Builds a new image and replaces the old one only when that worked.
  image)
    touch image-tried
    incus delete --force image-build 2>/dev/null || true
    incus launch --quiet images:ubuntu/26.04/cloud image-build --profile job </dev/null
    wait_for_network image-build
    incus file push --quiet --mode 0755 provision-image.sh image-build/root/provision.sh
    incus file push --quiet --mode 0755 --create-dirs job-started.sh image-build/opt/ci-runner/job-started.sh
    incus exec image-build -- /root/provision.sh </dev/null
    incus stop image-build
    incus publish --quiet image-build --alias job-next --reuse --compression none
    incus delete image-build
    old=$(incus image list job --format json | jq -r '.[] | select(any(.aliases[]; .name == "job")) | .fingerprint')
    [ -z "$old" ] || incus image delete "$old"
    incus image alias rename job-next job
    touch image-built
    ;;
  image-is-old)
    incus image info job >/dev/null 2>&1 || exit 0
    [ -z "$(find image-built -mtime -7 2>/dev/null)" ] && [ -z "$(find image-tried -mmin -60 2>/dev/null)" ]
    ;;
  start)
    incus launch --quiet job "$2" --ephemeral --profile job </dev/null
    wait_for_network "$2"
    # Job results are uploads, so an upload has to work before this container takes a job.
    incus exec "$2" -- bash -c 'for _ in $(seq 20); do head -c 200000 /dev/zero | curl -s -m 10 -o /dev/null --data-binary @- https://results-receiver.actions.githubusercontent.com/ && exit; sleep 1; done; exit 1' </dev/null
    ;;
  # Node sizes its heap from the container's memory, and the builds need the 4 GB they get on GitHub's larger machine.
  # Reads the one-job registration from stdin, which keeps it out of process lists. The job itself can read it: the runner stores it.
  # A job controls this output, so only short, printable lines leave the VM.
  run)
    incus exec "$2" --user "$(incus exec "$2" -- id -u runner </dev/null)" --cwd /home/runner/actions-runner \
      --env HOME=/home/runner --env USER=runner --env LANG=C.UTF-8 --env NODE_OPTIONS=--max-old-space-size=4096 \
      --env ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/ci-runner/job-started.sh \
      -- bash -c 'read -r ACTIONS_RUNNER_INPUT_JITCONFIG; export ACTIONS_RUNNER_INPUT_JITCONFIG; exec ./run.sh </dev/null' 2>&1 |
      stdbuf -oL tr -cd '\n\040-\176' | stdbuf -oL fold -w 200 |
      awk '/Running job|completed with result|rror/ && n++ < 20 { print; fflush() } /Running job/ { ran = 1 } END { exit !ran }'
    ;;
  delete)
    delete_container "$2"
    ;;
  # Jobs share the outer VM's kernel, so its security updates have to take effect.
  needs-restart)
    [ -f /run/reboot-required ] && ! pgrep -f Runner.Worker >/dev/null && ! incus info image-build >/dev/null 2>&1
    ;;
  # The longest job timeout in ci.yml is 20 minutes. This ends jobs that GitHub failed to end.
  delete-frozen)
    for pid in $(pgrep --older 2700 -f Runner.Worker); do
      name=$(grep -o "hinacode-ci-[0-9]*-[0-9]*" "/proc/$pid/cgroup" | head -1) || continue
      echo "deleting $name after 45 minutes"
      incus delete --force "$name"
    done
    ;;
  delete-all)
    incus list --format csv --columns n | while read -r name; do delete_container "$name" || true; done
    ;;
  *) exit 64 ;;
esac
