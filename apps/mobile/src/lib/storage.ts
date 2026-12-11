import { File, Paths } from "expo-file-system"
import * as SecureStore from "expo-secure-store"
import type { StateStorage } from "zustand/middleware"
import type { RememberedAnswers } from "./connection"
import { DEVICE_KEY, newDeviceKey, readDeviceKey } from "./device-key"
import { parseRelayAccount, RELAY_ACCOUNT_KEY, type RelayAccount } from "./relay-account"
import { parsePreferences, PREFERENCES_KEY, type Preferences } from "./preferences"
import { LEGACY_KEY, newServerId, parseStoredServers, SERVERS_KEY, type StoredServer } from "./stored-target"

export async function loadServers() {
  const [raw, legacy] = await Promise.all([SecureStore.getItemAsync(SERVERS_KEY), SecureStore.getItemAsync(LEGACY_KEY)])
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

const answerWrites = new Map<string, Promise<void>>()
const unwrittenAnswers = new Map<string, RememberedAnswers>()

// FIXME: expo-file-system rejects one of two writes that both find no file, so writes queue per server.
export function saveAnswers(serverId: string, answers: RememberedAnswers) {
  const queued = unwrittenAnswers.has(serverId)
  unwrittenAnswers.set(serverId, answers)
  if (queued) return answerWrites.get(serverId)!
  const write = (answerWrites.get(serverId) ?? Promise.resolve())
    .then(() => {
      const newest = unwrittenAnswers.get(serverId)
      unwrittenAnswers.delete(serverId)
      answersFile(serverId).write(JSON.stringify(newest))
    })
    .catch(() => {})
  answerWrites.set(serverId, write)
  return write
}

export async function clearAnswers(serverId: string) {
  const file = answersFile(serverId)
  if (file.exists) file.delete()
}

const documentFile = (name: string) => new File(Paths.document, `${encodeURIComponent(name)}.json`)

export const documentStorage: StateStorage = {
  getItem: (name) => {
    const file = documentFile(name)
    return file.exists ? file.textSync() : null
  },
  setItem: (name, value) => documentFile(name).writeSync(value),
  removeItem: (name) => {
    const file = documentFile(name)
    if (file.exists) file.delete()
  },
}
