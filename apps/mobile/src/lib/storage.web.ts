import type { StateStorage } from "zustand/middleware"
import type { RememberedAnswers } from "./connection"
import type { OutboxFiles } from "./outbox-store"
import { DEVICE_KEY, newDeviceKey, readDeviceKey } from "./device-key"
import { parseRelayAccount, RELAY_ACCOUNT_KEY, type RelayAccount } from "./relay-account"
import { parsePreferences, PREFERENCES_KEY, type Preferences } from "./preferences"
import { LEGACY_KEY, newServerId, parseStoredServers, SERVERS_KEY, type StoredServer } from "./stored-target"

export function loadServersSync(): readonly StoredServer[] | null {
  if (localStorage.getItem(LEGACY_KEY) !== null) return null
  return parseStoredServers(localStorage.getItem(SERVERS_KEY), null, newServerId)
}

export const loadDeviceKeySync = () => readDeviceKey(localStorage.getItem(DEVICE_KEY))

export const loadPreferencesSync = () => parsePreferences(localStorage.getItem(PREFERENCES_KEY))

export async function loadServers() {
  const legacy = localStorage.getItem(LEGACY_KEY)
  const servers = parseStoredServers(localStorage.getItem(SERVERS_KEY), legacy, newServerId)
  if (legacy !== null) {
    await saveServers(servers)
    localStorage.removeItem(LEGACY_KEY)
  }
  return servers
}

export const saveServers = async (servers: readonly StoredServer[]) =>
  localStorage.setItem(SERVERS_KEY, JSON.stringify(servers))

export async function loadDeviceKey() {
  const stored = readDeviceKey(localStorage.getItem(DEVICE_KEY))
  if (stored !== null) return stored
  const created = newDeviceKey()
  localStorage.setItem(DEVICE_KEY, created.stored)
  return created.key
}

export const loadPreferences = async () => parsePreferences(localStorage.getItem(PREFERENCES_KEY))

export const savePreferences = async (preferences: Preferences) =>
  localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences))

export const loadRelayAccount = async () => parseRelayAccount(localStorage.getItem(RELAY_ACCOUNT_KEY))

export const saveRelayAccount = async (account: RelayAccount) =>
  localStorage.setItem(RELAY_ACCOUNT_KEY, JSON.stringify(account))

export const clearRelayAccount = async () => localStorage.removeItem(RELAY_ACCOUNT_KEY)

const answersKey = (serverId: string) => `hinacode.answers.${serverId}`

export function loadAnswersSync(serverId: string): RememberedAnswers | null {
  try {
    return JSON.parse(localStorage.getItem(answersKey(serverId)) ?? "null") as RememberedAnswers | null
  } catch {
    return null
  }
}

export const loadAnswers = async (serverId: string) => loadAnswersSync(serverId)

export async function saveAnswers(serverId: string, answers: RememberedAnswers) {
  try {
    localStorage.setItem(answersKey(serverId), JSON.stringify(answers))
  } catch {
  }
}

export const clearAnswers = async (serverId: string) => localStorage.removeItem(answersKey(serverId))

export const documentStorage: StateStorage = localStorage

export const flushAnswers = () => {}
export const flushDocumentStorage = () => {}

const OUTBOX_PREFIX = "hinacode.outbox."

export const outboxFiles: OutboxFiles = {
  list: () => Object.keys(localStorage).filter((key) => key.startsWith(OUTBOX_PREFIX)),
  read: (key) => localStorage.getItem(key) ?? "",
  setAside: (key) => {
    localStorage.setItem(`damaged.${key}`, localStorage.getItem(key) ?? "")
    localStorage.removeItem(key)
  },
  write: (id, text) => localStorage.setItem(OUTBOX_PREFIX + id, text),
  remove: (id) => localStorage.removeItem(OUTBOX_PREFIX + id),
}
