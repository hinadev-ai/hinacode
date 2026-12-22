const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export const WORK_CHECK_TIMEOUT_SECONDS = 120

const DONE = "hinacode-work-check-done"

export const workCheckScript = (required: ReadonlyArray<string>) => `set -uo pipefail
export GIT_OPTIONAL_LOCKS=0
check() {
  cd "$1" || return 1
  local head= branches= stashes=0 status unpushed print
  if git rev-parse -q --verify HEAD >/dev/null; then head=HEAD; fi
  if [ -d .git ]; then
    branches=--branches
    stashes=$(git stash list | wc -l) || return 1
  elif git symbolic-ref -q HEAD >/dev/null; then
    head=
  fi
  status=$(git status --porcelain=v1 --untracked-files=all) || return 1
  if [ -n "$head$branches" ]; then
    unpushed=$(git rev-list $branches $head --not --remotes) || return 1
  else
    unpushed=
  fi
  print=$({
    printf '%s\\n%s\\n' "$status" "$unpushed"
    git stash list
    if [ -n "$status" ]; then
      if git rev-parse -q --verify HEAD >/dev/null; then git diff --binary HEAD; else git diff --binary --cached; fi
      git ls-files -z --others --exclude-standard | xargs -0r cat --
    fi
  } | sha1sum | cut -d' ' -f1) || return 1
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$(printf '%s' "$status" | grep -c '')" "$stashes" "$(printf '%s' "$unpushed" | grep -c '')" "$print" "$1"
}
repos=$({
${required.map((path) => `  (cd ${quote(path)} && pwd -P) || exit 1`).join("\n")}
  find "$HOME" -maxdepth 7 \\( -name node_modules -o -path "$HOME/.cache" -o -path "$HOME/.hinacode/scratch" \\) -prune -o -name .git -print -prune 2>/dev/null |
    while IFS= read -r git; do (cd "$(dirname "$git")" && pwd -P); done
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
