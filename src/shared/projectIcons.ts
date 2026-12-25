import { Schema } from "effect"

export const PROJECT_ICON_IDS = [
  "code",
  "terminal",
  "branch",
  "bug",
  "package",
  "globe",
  "layout",
  "phone",
  "tablet",
  "laptop",
  "computer",
  "server",
  "cpu",
  "database",
  "plug",
  "table",
  "chart",
  "gauge",
  "flow",
  "link",
  "search",
  "flask",
  "brain",
  "robot",
  "palette",
  "image",
  "camera",
  "video",
  "headphones",
  "pencil",
  "book",
  "document",
  "translate",
  "chat",
  "megaphone",
  "calendar",
  "tag",
  "coin",
  "cart",
  "briefcase",
  "game",
  "rocket",
  "heart",
  "home",
  "shield",
  "key",
  "tools",
] as const

export type ProjectIconId = (typeof PROJECT_ICON_IDS)[number]

export const ProjectIconChoice = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/))

const known: ReadonlySet<string> = new Set(PROJECT_ICON_IDS)

const isProjectIconId = (icon: string): icon is ProjectIconId => known.has(icon)

export const projectIconId = ({ icon }: { readonly icon?: string | null | undefined }): ProjectIconId | null =>
  typeof icon === "string" && isProjectIconId(icon) ? icon : null
