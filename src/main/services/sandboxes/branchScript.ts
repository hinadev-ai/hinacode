const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

export const branchScript = (folder: string, branch: string) =>
  [
    "set -e",
    `cd "$HOME"/${quote(folder)}`,
    `git switch --quiet ${quote(branch)}`,
    `git merge --ff-only --quiet ${quote(`refs/remotes/origin/${branch}`)}`,
  ].join("\n")
