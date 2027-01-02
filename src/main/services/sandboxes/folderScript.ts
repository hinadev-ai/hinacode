import type { ThreadExport } from "../../../shared/domain.ts"

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const IMAGES = ["png", "jpg", "jpeg", "gif", "webp", "svg"].map((extension) => `-iname '*.${extension}'`).join(" -o ")

export const folderScript = ({ kind, path }: ThreadExport["folders"][number]) => {
  const slash = path.lastIndexOf("/")
  const name = quote(path.slice(slash + 1))
  const files =
    kind === "scratch"
      ? `find ${name} -path ${name}/secrets -prune -o -type f \\( ${IMAGES} \\) -size -10M -print0`
      : `find ${name} -type f -print0`
  return `set -euo pipefail\ncd ${quote(path.slice(0, slash) || "/")}\n${files} | tar --null --no-recursion -T - --format=pax -cf - | base64 -w0`
}
