import {
  FileCodeIcon,
  FileIcon,
  FileMusicIcon,
  FileTextIcon,
  FileVideoIcon,
  type IconComponent,
  ImageIcon,
  MarkdownIcon,
} from "@hinacode/icons"
import { extensionOf, type FilePreview, previewOf } from "../lib/filePreview.ts"

const iconsByPreview: Readonly<Record<FilePreview, IconComponent>> = {
  image: ImageIcon,
  svg: ImageIcon,
  video: FileVideoIcon,
  audio: FileMusicIcon,
  html: FileCodeIcon,
  markdown: MarkdownIcon,
}

const iconsByExtension: Readonly<Record<string, IconComponent>> = {
  mdx: MarkdownIcon,
  txt: FileTextIcon,
  json: FileTextIcon,
  yaml: FileTextIcon,
  yml: FileTextIcon,
  toml: FileTextIcon,
}
const CODE = /^(ts|tsx|js|jsx|mjs|cjs|css|py|rs|go|rb|java|kt|swift|c|h|cpp|sh|sql)$/

export const fileIcon = (name: string): IconComponent => {
  const preview = previewOf(name)
  if (preview !== null) return iconsByPreview[preview]
  const extension = extensionOf(name)
  return iconsByExtension[extension] ?? (CODE.test(extension) ? FileCodeIcon : FileIcon)
}
