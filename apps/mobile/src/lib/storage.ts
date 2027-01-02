import { Directory, File, Paths } from "expo-file-system"
import * as SecureStore from "expo-secure-store"
import type { StateStorage } from "zustand/middleware"
import type { RememberedAnswers } from "./connection"
import type { OutboxFiles } from "./outbox-store"
import { DEVICE_KEY, newDeviceKey, readDeviceKey } from "./device-key"
import { parseRelayAccount, RELAY_ACCOUNT_KEY, type RelayAccount } from "./relay-account"
import { parsePreferences, PREFERENCES_KEY, type Preferences } from "./preferences"
import { LEGACY_KEY, newServerId, parseStoredServers, SERVERS_KEY, type StoredServer } from "./stored-target"

const canReadSecureStoreSync = () => typeof SecureStore.getItem === "function"

export function loadServersSync(): readonly StoredServer[] | null {
  if (!canReadSecureStoreSync()) return null
  try {
    const raw = SecureStore.getItem(SERVERS_KEY)
    if (raw === null && SecureStore.getItem(LEGACY_KEY) !== null) return null
    return parseStoredServers(raw, null, newServerId)
  } catch {
    return null
  }
}

export function loadDeviceKeySync() {
  if (!canReadSecureStoreSync()) return null
  try {
    return readDeviceKey(SecureStore.getItem(DEVICE_KEY))
  } catch {
    return null
  }
}

export function loadPreferencesSync(): Preferences | null {
  if (!canReadSecureStoreSync()) return null
  try {
    return parsePreferences(SecureStore.getItem(PREFERENCES_KEY))
  } catch {
    return null
  }
}

export async function loadServers() {
  const raw = await SecureStore.getItemAsync(SERVERS_KEY)
  const legacy = raw === null ? await SecureStore.getItemAsync(LEGACY_KEY) : null
  const servers = parseStoredServers(raw, legacy, newServerId)
  if (legacy !== null) {
    await saveServers(servers)
    await SecureStore.deleteItemAsync(LEGACY_KEY)
  }
  return servers
}

export const saveServers = (servers: readonly StoredServer[]) =>
  SecureStore.setItemAsync(SERVERS_KEY, JSON.stringify(servers))

export async function loadDeviceKey() {
  const stored = readDeviceKey(await SecureStore.getItemAsync(DEVICE_KEY))
  if (stored !== null) return stored
  const created = newDeviceKey()
  await SecureStore.setItemAsync(DEVICE_KEY, created.stored)
  return created.key
}

export const loadPreferences = async () => parsePreferences(await SecureStore.getItemAsync(PREFERENCES_KEY))

export const savePreferences = (preferences: Preferences) =>
  SecureStore.setItemAsync(PREFERENCES_KEY, JSON.stringify(preferences))

export const loadRelayAccount = async () => parseRelayAccount(await SecureStore.getItemAsync(RELAY_ACCOUNT_KEY))

export const saveRelayAccount = (account: RelayAccount) =>
  SecureStore.setItemAsync(RELAY_ACCOUNT_KEY, JSON.stringify(account))

export const clearRelayAccount = () => SecureStore.deleteItemAsync(RELAY_ACCOUNT_KEY)

// FIXME: a server's last lists run to hundreds of kilobytes, too big for SecureStore, so they live in the OS cache.
const answersFile = (serverId: string) => new File(Paths.cache, `answers-${encodeURIComponent(serverId)}.json`)

export async function loadAnswers(serverId: string): Promise<RememberedAnswers | null> {
  try {
    const file = answersFile(serverId)
    return file.exists ? (JSON.parse(await file.text()) as RememberedAnswers) : null
  } catch {
    return null
  }
}

export function loadAnswersSync(serverId: string): RememberedAnswers | null {
  try {
    const file = answersFile(serverId)
    return file.exists ? (JSON.parse(file.textSync()) as RememberedAnswers) : null
  } catch {
    return null
  }
}

const ANSWER_SAVE_DELAY_MS = 150
const answerWrites = new Map<string, Promise<void>>()
const unwrittenAnswers = new Map<string, RememberedAnswers>()
const answerTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingAnswerResolvers = new Map<string, { readonly promise: Promise<void>; readonly resolve: () => void }>()

function drainAnswers(serverId: string) {
  const timer = answerTimers.get(serverId)
  if (timer !== undefined) {
    clearTimeout(timer)
    answerTimers.delete(serverId)
  }
  const pending = pendingAnswerResolvers.get(serverId)
  pendingAnswerResolvers.delete(serverId)
  if (!unwrittenAnswers.has(serverId)) {
    void (answerWrites.get(serverId) ?? Promise.resolve()).finally(() => pending?.resolve())
    return
  }
  const write = (answerWrites.get(serverId) ?? Promise.resolve())
    .then(() => {
      const newest = unwrittenAnswers.get(serverId)
      if (newest === undefined) return
      unwrittenAnswers.delete(serverId)
      return answersFile(serverId).write(JSON.stringify(newest))
    })
    .catch(() => {})
    .finally(() => {
      pending?.resolve()
    })
  answerWrites.set(serverId, write)
}

// FIXME: expo-file-system rejects one of two writes that both find no file, so writes queue per server.
export function saveAnswers(serverId: string, answers: RememberedAnswers) {
  unwrittenAnswers.set(serverId, answers)
  const existingTimer = answerTimers.get(serverId)
  if (existingTimer !== undefined) clearTimeout(existingTimer)
  let pending = pendingAnswerResolvers.get(serverId)
  if (pending === undefined) {
    let resolve!: () => void
    const promise = new Promise<void>((done) => {
      resolve = done
    })
    pending = { promise, resolve }
    pendingAnswerResolvers.set(serverId, pending)
  }
  answerTimers.set(
    serverId,
    setTimeout(() => drainAnswers(serverId), ANSWER_SAVE_DELAY_MS),
  )
  return pending.promise
}

export function flushAnswers() {
  for (const serverId of unwrittenAnswers.keys()) drainAnswers(serverId)
}

export async function clearAnswers(serverId: string) {
  const timer = answerTimers.get(serverId)
  if (timer !== undefined) {
    clearTimeout(timer)
    answerTimers.delete(serverId)
  }
  unwrittenAnswers.delete(serverId)
  const pending = pendingAnswerResolvers.get(serverId)
  pendingAnswerResolvers.delete(serverId)
  pending?.resolve()
  const file = answersFile(serverId)
  if (file.exists) file.delete()
}

const DOCUMENT_SAVE_DELAY_MS = 400
const documentCache = new Map<string, string | null>()
const dirtyDocuments = new Map<string, string>()
const documentTimers = new Map<string, ReturnType<typeof setTimeout>>()

const documentFile = (name: string) => new File(Paths.document, `${encodeURIComponent(name)}.json`)

export function flushDocumentStorage() {
  for (const timer of documentTimers.values()) clearTimeout(timer)
  documentTimers.clear()
  for (const [name, value] of dirtyDocuments) {
    dirtyDocuments.delete(name)
    try {
      documentFile(name).writeSync(value)
    } catch {}
  }
}

export const documentStorage: StateStorage = {
  getItem: (name) => {
    if (documentCache.has(name)) return documentCache.get(name) ?? null
    const file = documentFile(name)
    const value = file.exists ? file.textSync() : null
    documentCache.set(name, value)
    return value
  },
  setItem: (name, value) => {
    documentCache.set(name, value)
    dirtyDocuments.set(name, value)
    const existing = documentTimers.get(name)
    if (existing !== undefined) clearTimeout(existing)
    documentTimers.set(
      name,
      setTimeout(() => {
        documentTimers.delete(name)
        const pending = dirtyDocuments.get(name)
        if (pending === undefined) return
        dirtyDocuments.delete(name)
        try {
          documentFile(name).writeSync(pending)
        } catch {}
      }, DOCUMENT_SAVE_DELAY_MS),
    )
  },
  removeItem: (name) => {
    documentCache.set(name, null)
    dirtyDocuments.delete(name)
    const existing = documentTimers.get(name)
    if (existing !== undefined) {
      clearTimeout(existing)
      documentTimers.delete(name)
    }
    const file = documentFile(name)
    if (file.exists) file.delete()
  },
}

const outboxDirectory = () => {
  const directory = new Directory(Paths.document, "outbox")
  directory.create({ intermediates: true, idempotent: true })
  return directory
}

export const outboxFiles: OutboxFiles = {
  list: () =>
    outboxDirectory()
      .list()
      .flatMap((entry) => (entry instanceof File && entry.name.endsWith(".json") ? [entry.name] : [])),
  read: (name) => new File(outboxDirectory(), name).textSync(),
  setAside: (name) => {
    const directory = outboxDirectory()
    new File(directory, name).moveSync(new File(directory, `${name}.damaged`), { overwrite: true })
  },
  write: (id, text) => {
    const directory = outboxDirectory()
    const partial = new File(directory, `${id}.partial`)
    partial.writeSync(text)
    partial.moveSync(new File(directory, `${id}.json`), { overwrite: true })
  },
  remove: (id) => {
    const file = new File(outboxDirectory(), `${id}.json`)
    if (file.exists) file.delete()
  },
}
