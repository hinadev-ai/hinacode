import NetInfo, { type NetInfoState } from "@react-native-community/netinfo"
import * as Linking from "expo-linking"
import { AppState } from "react-native"
import { parsePairingUrl, type PairingTarget } from "@shared/remote.ts"
import {
  networkChanged,
  onEvent,
  onRemembered,
  readRememberedList,
  restoreAnswers,
  setDevice,
  setForeground,
  setServers,
  setWatching,
  storedServers,
  useConnection,
} from "@/lib/connection"
import { recoverPickedPhotos } from "@/lib/attach-files"
import { deviceName, provideRandomValues } from "@/lib/device"
import { keepOnlyDraftFiles } from "@/lib/draft-file-store"
import { clearFiles } from "@/lib/file-store"
import {
  clearAnswers,
  flushAnswers,
  flushDocumentStorage,
  loadAnswersSync,
  loadDeviceKey,
  loadDeviceKeySync,
  loadPreferencesSync,
  loadServers,
  loadServersSync,
  saveAnswers,
  saveServers,
} from "@/lib/storage"
import { addPairing, newServerId, type StoredServer } from "@/lib/stored-target"
import { useDrafts } from "@/stores/drafts"
import { isTranscriptPush, useMessages } from "@/stores/messages"
import { startOutbox } from "@/stores/outbox"
import { usePreferences } from "@/stores/preferences"
import { usePullRequests } from "@/stores/pull-requests"
import { useRelayAccount } from "@/stores/relay-account"
import { useSubagents } from "@/stores/subagents"
import { useThreads } from "@/stores/threads"
import { useUnseen } from "@/stores/unseen"

export function pair(target: PairingTarget) {
  const { servers, id } = addPairing(storedServers(), target, newServerId)
  setServers(servers)
  return id
}

export function forgetServer(id: string) {
  setServers(storedServers().filter((server) => server.id !== id))
  if (useConnection.getState().servers.length === 0) return
  void useThreads.getState().load()
  void usePullRequests.getState().load()
}

export function renameServer(id: string, name: string) {
  setServers(storedServers().map((server) => (server.id === id ? { ...server, name } : server)))
}

let started: Promise<void> | undefined
let ready = false

export const isAppStarted = () => ready

export function startAppSync(): boolean {
  if (ready) return true
  if (started !== undefined) return false
  provideRandomValues()
  const servers = loadServersSync()
  const deviceKey = loadDeviceKeySync()
  const preferences = loadPreferencesSync()
  if (servers === null || deviceKey === null || preferences === null) return false
  usePreferences.setState(preferences)
  followForeground()
  finishStart(servers, deviceKey)
  ready = true
  started = Promise.resolve()
  return true
}

export const startApp = () => {
  if (startAppSync()) return started!
  return (started ??= start())
}

function finishStart(servers: readonly StoredServer[], deviceKey: Awaited<ReturnType<typeof loadDeviceKey>>) {
  setDevice({ key: deviceKey, name: deviceName })
  if (useConnection.getState().servers.length === 0) {
    setServers(servers)
    showLastLists(servers.map((server) => server.id))
  }
  saveServerChanges()
  onRemembered((serverId, answers) => void saveAnswers(serverId, answers))
  void useRelayAccount.getState().restore()
  followNetwork()
  routePushes()
  followConnection()
  startOutbox()
  keepOnlyDraftFiles(new Set(Object.values(useDrafts.getState().files).flatMap((files) => files.map(({ id }) => id))))
  recoverPickedPhotos().catch((cause: unknown) => console.error("Could not recover the picked photos", cause))
  useMessages.subscribe((state, previous) => {
    if (state.watched !== previous.watched) setWatching([...state.watched])
  })
  pairFromLinks()
}

async function start() {
  provideRandomValues()
  followForeground()
  const [servers, deviceKey] = await Promise.all([
    loadServers(),
    loadDeviceKey(),
    usePreferences.getState().restore(),
  ])
  finishStart(servers, deviceKey)
  ready = true
}

function saveServerChanges() {
  let saved = storedServers()
  useConnection.subscribe(() => {
    const next = storedServers()
    if (JSON.stringify(next) === JSON.stringify(saved)) return
    for (const { id } of saved) {
      if (next.some((server) => server.id === id)) continue
      void clearAnswers(id)
      void clearFiles(id)
    }
    saved = next
    void saveServers(next)
  })
}

function followForeground() {
  setForeground(AppState.currentState !== "background")
  AppState.addEventListener("change", (state) => {
    if (state === "active" || state === "background") setForeground(state === "active")
    if (state === "active") void useRelayAccount.getState().sync()
    else {
      flushDocumentStorage()
      flushAnswers()
    }
  })
}

function followNetwork() {
  let network: string | null = null
  NetInfo.addEventListener((state) => {
    const next = networkIdentity(state)
    if (network !== null && next !== network && state.isConnected !== false) networkChanged()
    network = next
  })
}

function routePushes() {
  onEvent((event) => {
    if (event.type === "transcript.truncated") useUnseen.getState().clear(event.threadId)
    if (isTranscriptPush(event)) useMessages.getState().receive(event)
    else if (event.type === "thread.updated" && event.thread.sideOf === null) useThreads.getState().upsert(event.thread)
    else if (event.type === "thread.removed") useThreads.getState().remove(event.id)
    else if (event.type === "projects.changed") void useThreads.getState().load()
    else if (event.type === "worktree.updated") useThreads.getState().upsertWorktree(event.worktree)
    else if (event.type === "thread.pullRequests") usePullRequests.getState().replace(event.threadId, event.links)
    else if (event.type === "thread.subagents") useSubagents.getState().replace(event.threadId, event.subagents)
  })
}

function followConnection() {
  useConnection.subscribe((state, previous) => {
    if (state.generation !== previous.generation && state.generation !== 0) {
      void useThreads.getState().load()
      void usePullRequests.getState().load()
      useMessages.getState().reload()
      useSubagents.getState().reload()
    }
    if (state.paired !== previous.paired) {
      useMessages.getState().reset()
      useSubagents.getState().reset()
    }
  })
}

function pairFromLinks() {
  const pairFrom = (url: string | null) => {
    const target = url === null ? null : parsePairingUrl(url)
    if (target !== null) pair(target)
  }
  void Linking.getInitialURL().then(pairFrom)
  Linking.addEventListener("url", ({ url }) => pairFrom(url))
}

function showLastLists(serverIds: readonly string[]) {
  let restoredAny = false
  for (const id of serverIds) {
    const answers = loadAnswersSync(id)
    if (answers === null) continue
    restoreAnswers(id, answers)
    restoredAny = true
  }
  if (!restoredAny) return
  const projects = readRememberedList("projects.list")
  const worktrees = readRememberedList("worktrees.list")
  const threads = readRememberedList("threads.list")
  if (projects !== null && worktrees !== null && threads !== null) {
    useThreads.getState().hydrate(projects, worktrees, threads)
  }
  if (useThreads.getState().status === "loading") void useThreads.getState().load()
  void usePullRequests.getState().load()
}

const networkIdentity = (state: NetInfoState) =>
  [state.type, state.isConnected, state.details !== null && "ipAddress" in state.details ? state.details.ipAddress : ""].join(
    "|",
  )
