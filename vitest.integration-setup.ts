import { vi } from "vitest"

// FIXME: Vitest has no setting for the `vi.waitFor` timeout, so this matches it to `expect.poll` in vitest.config.ts.
const TIMEOUT_MS = 10_000

const waitFor = vi.waitFor

vi.waitFor = (callback, options) =>
  waitFor(callback, typeof options === "object" ? { timeout: TIMEOUT_MS, ...options } : (options ?? TIMEOUT_MS))
