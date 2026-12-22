import { m } from "../paraglide/messages.js"
import { rankPalette } from "./rank.ts"
import { fileSearchSource, rankLiteral, threadSearchSource } from "./search.tsx"
import {
  commandsSource,
  filesSource,
  importSessionSource,
  newThreadSource,
  projectsSource,
  settingsPagesSource,
  themesSource,
  threadActionsSource,
  threadsSource,
} from "./sources.tsx"
import type { PaletteGroup, PaletteMode } from "./types.ts"
import { COMMAND_PREFIX, IMPORT_SESSION_PREFIX, NEW_THREAD_PREFIX, SEARCH_PREFIX } from "./usePalette.ts"

const goTo: PaletteMode = {
  id: "goto",
  prefix: "",
  placeholder: m.palette_placeholder,
  sources: [threadsSource, projectsSource, filesSource],
}

const paletteModes: ReadonlyArray<PaletteMode> = [
  {
    id: "commands",
    prefix: COMMAND_PREFIX,
    placeholder: m.palette_commands_placeholder,
    sources: [threadActionsSource, commandsSource, settingsPagesSource, themesSource],
    groupOrder: ["thread", "navigate", "view", "tabs", "terminal", "settings", "appearance"],
  },
  {
    id: "search",
    prefix: SEARCH_PREFIX,
    placeholder: m.palette_search_placeholder,
    sources: [threadSearchSource, fileSearchSource],
    rank: rankLiteral,
  },
  {
    id: "newThread",
    prefix: NEW_THREAD_PREFIX,
    placeholder: m.palette_new_thread_placeholder,
    sources: [newThreadSource],
    rank: (items, query) => rankPalette(items, query, []),
    runsChords: true,
  },
  {
    id: "importSession",
    prefix: IMPORT_SESSION_PREFIX,
    placeholder: m.palette_import_session_placeholder,
    sources: [importSessionSource],
    rank: (items, query) => rankPalette(items, query, []),
  },
  goTo,
]

export const modeOf = (text: string): { mode: PaletteMode; query: string } => {
  const mode =
    paletteModes
      .filter((candidate) => text.startsWith(candidate.prefix))
      .toSorted((a, b) => b.prefix.length - a.prefix.length)[0] ?? goTo
  return { mode, query: text.slice(mode.prefix.length).trim() }
}

export const groupLabels: Record<PaletteGroup, () => string> = {
  threads: m.palette_group_threads,
  projects: m.palette_group_projects,
  files: m.palette_group_files,
  commands: m.palette_group_commands,
  thread: m.palette_group_thread,
  navigate: m.palette_group_navigate,
  view: m.palette_group_view,
  tabs: m.palette_group_tabs,
  terminal: m.palette_group_terminal,
  settings: m.palette_group_settings,
  appearance: m.settings_appearance,
}
