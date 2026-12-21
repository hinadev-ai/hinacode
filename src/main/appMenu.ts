import { type BaseWindow, BrowserWindow, Menu, type MenuItemConstructorOptions, shell } from "electron"
import { Effect, Stream } from "effect"
import { EVENT_CHANNEL } from "../shared/channels.ts"
import type { MenuCommand, PushEvent } from "../shared/contract.ts"
import type { Locale } from "../shared/domain.ts"
import { threadIdOfWindowEntry } from "../shared/threadWindows.ts"
import * as m from "../renderer/paraglide/messages.js"
import { isAppDocument } from "./security.ts"
import { ClientSettings } from "./services/ClientSettings.ts"

const MIN_ZOOM_LEVEL = -5
const MAX_ZOOM_LEVEL = 5
const ZOOM_STEP = 0.5

const run = (command: MenuCommand) => (_item: unknown, window: BaseWindow | undefined) => {
  const event: typeof PushEvent.Encoded = { type: "menu.command", command }
  if (window instanceof BrowserWindow) window.webContents.send(EVENT_CHANNEL, event)
}

const hasPanelTabs = (window: BrowserWindow, appUrl: string) => {
  const url = window.webContents.getURL()
  const entry = URL.parse(url)?.searchParams.get("entry") ?? null
  return isAppDocument(url, appUrl) && (entry === null || threadIdOfWindowEntry(entry) !== null)
}

const closeTabOrWindow = (appUrl: string) => (item: unknown, window: BaseWindow | undefined) => {
  if (window instanceof BrowserWindow && hasPanelTabs(window, appUrl)) run("panelTab.close")(item, window)
  else window?.close()
}

const targetWebContents = (window: BaseWindow | undefined) => {
  const resolved = window instanceof BrowserWindow ? window : BrowserWindow.getFocusedWindow()
  return resolved === null || resolved.isDestroyed() ? null : resolved.webContents
}

const adjustZoom = (window: BaseWindow | undefined, delta: number) => {
  const contents = targetWebContents(window)
  if (contents === null) return
  const next = Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, contents.getZoomLevel() + delta))
  contents.setZoomLevel(next)
}

const appMenu = (locale: Locale, appUrl: string, dataDir: string, requestQuit: () => void) => {
  const mac = process.platform === "darwin"
  const settings: MenuItemConstructorOptions = {
    label: m.menu_settings({}, { locale }),
    accelerator: "CmdOrCtrl+,",
    click: run("settings.open"),
  }
  const checkUpdates: MenuItemConstructorOptions = {
    label: m.menu_check_updates({}, { locale }),
    click: run("updates.check"),
  }
  return Menu.buildFromTemplate([
    ...(mac
      ? [
          {
            label: m.app_name({}, { locale }),
            submenu: [
              { role: "about", label: m.menu_about({}, { locale }) },
              checkUpdates,
              { type: "separator" },
              settings,
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide", label: m.menu_hide({}, { locale }) },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { label: m.menu_quit({}, { locale }), accelerator: "Cmd+Q", click: requestQuit },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: m.menu_file({}, { locale }),
      submenu: [
        { label: m.command_thread_new({}, { locale }), accelerator: "CmdOrCtrl+N", click: run("thread.new") },
        { label: m.menu_new_tab({}, { locale }), accelerator: "CmdOrCtrl+T", click: run("workspaceTab.new") },
        {
          label: m.menu_add_project({}, { locale }),
          accelerator: "CmdOrCtrl+Shift+N",
          click: run("project.add"),
        },
        { type: "separator" },
        ...(mac ? [] : [settings, { type: "separator" } satisfies MenuItemConstructorOptions]),
        {
          label: m.menu_close_tab({}, { locale }),
          accelerator: "CmdOrCtrl+W",
          click: closeTabOrWindow(appUrl),
        },
        {
          label: m.menu_reopen_tab({}, { locale }),
          accelerator: "CmdOrCtrl+Shift+T",
          click: run("workspaceTab.reopen"),
        },
        {
          label: m.menu_close_window({}, { locale }),
          accelerator: "CmdOrCtrl+Shift+W",
          role: "close",
        },
        ...(mac
          ? []
          : [
              { type: "separator" } satisfies MenuItemConstructorOptions,
              checkUpdates,
              { role: "quit", label: m.menu_quit({}, { locale }) } satisfies MenuItemConstructorOptions,
            ]),
      ],
    },
    { role: "editMenu" },
    {
      label: m.menu_view({}, { locale }),
      submenu: [
        {
          label: m.command_palette_open({}, { locale }),
          accelerator: "CmdOrCtrl+P",
          click: run("palette.open"),
        },
        {
          label: m.command_palette_commands({}, { locale }),
          accelerator: "CmdOrCtrl+Shift+P",
          click: run("palette.commands"),
        },
        { type: "separator" },
        {
          label: m.menu_split_thread({}, { locale }),
          accelerator: "CmdOrCtrl+\\",
          click: run("workspaceTab.split"),
        },
        { label: m.command_sidebar_toggle({}, { locale }), click: run("sidebar.toggle") },
        { label: m.command_side_panel_toggle({}, { locale }), click: run("sidePanel.toggle") },
        { label: m.command_terminal_toggle({}, { locale }), click: run("terminal.toggle") },
        { type: "separator" },
        {
          label: "Reload",
          accelerator: "CmdOrCtrl+R",
          click: (_item, window) => targetWebContents(window)?.reload(),
        },
        {
          label: "Force Reload",
          accelerator: "CmdOrCtrl+Shift+R",
          click: (_item, window) => targetWebContents(window)?.reloadIgnoringCache(),
        },
        {
          label: "Toggle Developer Tools",
          accelerator: mac ? "Alt+Command+I" : "Ctrl+Shift+I",
          click: (_item, window) => targetWebContents(window)?.toggleDevTools(),
        },
        { type: "separator" },
        {
          label: "Actual Size",
          click: (_item, window) => targetWebContents(window)?.setZoomLevel(0),
        },
        {
          label: "Zoom In",
          accelerator: "CmdOrCtrl+Plus",
          click: (_item, window) => adjustZoom(window, ZOOM_STEP),
        },
        {
          label: "Zoom Out",
          accelerator: "CmdOrCtrl+-",
          click: (_item, window) => adjustZoom(window, -ZOOM_STEP),
        },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      role: "windowMenu",
      label: m.menu_window({}, { locale }),
      submenu: [
        { label: m.menu_next_tab({}, { locale }), click: run("workspaceTab.next") },
        { label: m.menu_previous_tab({}, { locale }), click: run("workspaceTab.previous") },
        { type: "separator" },
        { role: "minimize" },
        { role: "zoom" },
        ...(mac
          ? [
              { type: "separator" } satisfies MenuItemConstructorOptions,
              { role: "front" } satisfies MenuItemConstructorOptions,
            ]
          : []),
      ],
    },
    {
      role: "help",
      label: m.menu_help({}, { locale }),
      submenu: [
        { label: m.command_shortcuts_show({}, { locale }), click: run("shortcuts.show") },
        { type: "separator" },
        { label: m.menu_open_data_folder({}, { locale }), click: () => void shell.openPath(dataDir) },
      ],
    },
  ])
}

export const keepAppMenu = (appUrl: string, dataDir: string, requestQuit: () => void) =>
  Effect.gen(function* () {
    const settings = yield* ClientSettings
    const changes = yield* settings.changes
    const { locale } = yield* settings.get
    Menu.setApplicationMenu(appMenu(locale, appUrl, dataDir, requestQuit))
    yield* changes.pipe(
      Stream.map((next) => next.locale),
      Stream.changes,
      Stream.runForEach((next) =>
        Effect.sync(() => Menu.setApplicationMenu(appMenu(next, appUrl, dataDir, requestQuit))),
      ),
    )
  }).pipe(Effect.scoped)
