const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export const WORK_CHECK_TIMEOUT_SECONDS = 120

const DONE = "hinacode-work-check-done"

export const workCheckScript = (required: ReadonlyArray<string>) => `set -uo pipefail
export GIT_OPTIONAL_LOCKS=0
seen=$(mktemp -d) || exit 1
trap 'rm -rf "$seen"' EXIT
check() {
  cd "$1" || return 1
  local bare common known head= since= status= stashes= commits unpushed print
  bare=$(git rev-parse --is-bare-repository) || return 1
  common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P) || return 1
  known="$seen/$(printf '%s' "$common" | sha1sum | cut -d' ' -f1)"
  if [ ! -e "$known" ]; then
    : > "$known" || return 1
    if git rev-parse -q --verify refs/stash >/dev/null; then stashes=$(git reflog show refs/stash) || return 1; fi
  fi
  if git rev-parse -q --verify HEAD >/dev/null; then head=HEAD; fi
  if [ -e "$common/description" ]; then since="--since=@$(stat -c %Y "$common/description")"; fi
  if [ "$bare" = false ]; then status=$(git status --porcelain=v1 --untracked-files=all) || return 1; fi
  commits=$({ git rev-list --branches $head --not --remotes && git rev-list $since --tags --not --remotes; } | sort -u) || return 1
  unpushed=$(printf '%s\\n' "$commits" | comm -23 - "$known") || return 1
  printf '%s\\n' "$commits" | sort -u -o "$known" - "$known" || return 1
  print=$({
    printf '%s\\n%s\\n%s\\n' "$status" "$unpushed" "$stashes"
    if [ -n "$status" ]; then
      if [ -n "$head" ]; then git diff --binary HEAD; else git diff --binary --cached; fi
      git ls-files -z --others --exclude-standard | xargs -0r cat --
    fi
  } | sha1sum | cut -d' ' -f1) || return 1
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$(printf '%s' "$status" | grep -c '')" "$(printf '%s' "$stashes" | grep -c '')" "$(printf '%s' "$unpushed" | grep -c .)" "$print" "$1"
}
found=$({
${required.map((path) => `  (cd ${quote(path)} && pwd -P) || exit 1`).join("\n")}
  find "$HOME" -maxdepth 7 \\( -name node_modules -o -path "$HOME/.cache" -o -path "$HOME/.codex/.tmp" -o -path "$HOME/.hinacode/scratch" \\) -prune -o \\( -name .git -o -name '*.git' -type d \\) -print -prune 2>/dev/null |
    while IFS= read -r git; do
      case "$git" in */.git) git=$(dirname "$git") ;; *) [ -e "$git/HEAD" ] || continue ;; esac
      (cd "$git" && pwd -P)
    done
}) || exit 1
repos=$({
  printf '%s\\n' "$found"
  printf '%s\\n' "$found" | while IFS= read -r repo; do
    [ -n "$repo" ] || continue
    git -C "$repo" worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r tree; do
      if [ -e "$tree/.git" ]; then (cd "$tree" && pwd -P); fi
    done
  done
}) || exit 1
while IFS= read -r repo; do
  [ -n "$repo" ] || continue
  (check "$repo") || { echo "could not check $repo" >&2; exit 1; }
done <<REPOS
$(printf '%s\\n' "$repos" | sort -u)
REPOS
echo ${DONE}
`

export interface RepositoryWork {
  readonly uncommitted: number
  readonly stashes: number
  readonly unpushed: number
}

const LINE = /^(\d+)\t(\d+)\t(\d+)\t([0-9a-f]{40})\t(.+)$/

export const workCheckLines = (stdout: string): ReadonlyArray<string> | null => {
  const lines = stdout.split("\n").filter((line) => line !== "")
  if (lines.pop() !== DONE || lines.some((line) => !LINE.test(line))) return null
  return lines
}

export const workAtRisk = (lines: ReadonlyArray<string>, baseline: ReadonlyArray<string>): RepositoryWork | null => {
  const known = new Set(baseline)
  const total = { uncommitted: 0, stashes: 0, unpushed: 0 }
  for (const line of lines) {
    const [, uncommitted, stashes, unpushed] = known.has(line) ? [] : (LINE.exec(line) ?? [])
    total.uncommitted += Number(uncommitted ?? 0)
    total.stashes += Number(stashes ?? 0)
    total.unpushed += Number(unpushed ?? 0)
  }
  return total.uncommitted + total.stashes + total.unpushed === 0 ? null : total
}
