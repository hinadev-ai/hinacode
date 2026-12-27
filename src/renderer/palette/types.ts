import type { ReactNode } from "react"
import type { ThemeId, Thread } from "../../shared/domain.ts"
import type { CommandContext, CommandSection, Keymap } from "../keybindings/commands.ts"
import type { Cloud } from "../lib/environments.ts"
import type { RankedGroup } from "./rank.ts"

export type PaletteGroup = "commands" | "threads" | "projects" | "files" | CommandSection | "appearance"

export interface PaletteItem {
  readonly id: string
  readonly group: PaletteGroup
  readonly title: string
  readonly label?: string
  readonly subtitle?: string
  readonly subtitleMatchesLast?: boolean
  readonly keywords?: ReadonlyArray<string>
  readonly chord?: string
  readonly icon?: ReactNode
  readonly cloud?: Cloud
  readonly checked?: boolean
  readonly run: () => void
}

export interface PaletteContext extends CommandContext {
  readonly keymap: Keymap
  readonly threads: Readonly<Record<string, Thread>>
  readonly clouds: ReadonlyArray<Cloud>
  readonly theme: ThemeId
}

export interface PaletteSource {
  readonly group: PaletteGroup
  readonly usesQuery?: boolean
  readonly items: (
    query: string,
    ctx: PaletteContext,
  ) => Promise<ReadonlyArray<PaletteItem>> | ReadonlyArray<PaletteItem>
}

export interface PaletteMode {
  readonly id: string
  readonly prefix: string
  readonly placeholder: () => string
  readonly sources: ReadonlyArray<PaletteSource>
  readonly rank?: (items: ReadonlyArray<PaletteItem>, query: string) => ReadonlyArray<RankedGroup>
  readonly runsChords?: boolean
  readonly groupOrder?: ReadonlyArray<PaletteGroup>
}
