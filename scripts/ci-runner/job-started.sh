#!/bin/bash
# GitHub's runner calls this before the first step of a job. A non-zero exit fails the job, and no step runs.
# A pull request cannot change it: it is in the image, and each container runs one job.
set -euo pipefail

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

# Ends a job that GitHub's own timeout failed to end.
sudo systemd-run --quiet --on-active=45min systemctl poweroff
