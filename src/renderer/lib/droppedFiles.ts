export function splitDropped(transfer: DataTransfer) {
  const files: Array<File> = []
  const folders: Array<File> = []
  for (const item of transfer.items) {
    const file = item.getAsFile()
    if (file === null) continue
    if (item.webkitGetAsEntry()?.isDirectory) folders.push(file)
    else files.push(file)
  }
  return { files, folders }
}

const BREAKS_CODE_SPAN = /[`\p{Cc}]/u

export const pathToken = (path: string) => (BREAKS_CODE_SPAN.test(path) ? JSON.stringify(path) : `\`${path}\``)
