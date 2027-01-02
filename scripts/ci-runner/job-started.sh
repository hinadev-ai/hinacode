#!/bin/bash
# GitHub's runner calls this before the first step of a job. A non-zero exit only fails the job: steps with
# "if: always()" would still run. So a refusal powers the container off and never returns.
# A pull request cannot change it: it is in the image, and each container runs one job.
set -euo pipefail
# The pause lets the runner upload the message. If poweroff fails, the script kills every process of its user, the runner included.
trap '[ $? = 0 ] || { sleep 5; sudo systemctl poweroff --force --force || kill -KILL -1; sleep infinity; }' EXIT

reject() {
  echo "::error::This runner refuses the job: $1"
  exit 1
}

repository=hinadev-ai/hinacode
[ "${GITHUB_REPOSITORY:-}" = "$repository" ] || reject "it belongs to another repository"

case "${GITHUB_EVENT_NAME:-}" in
  push | workflow_dispatch) ;;
  pull_request)
    head=$(jq -r '.pull_request.head.repo.full_name // "a deleted fork"' "$GITHUB_EVENT_PATH")
    [ "$head" = "$repository" ] || reject "the pull request comes from $head"
    ;;
  *) reject "event '${GITHUB_EVENT_NAME:-}' is not allowed" ;;
esac
