type Env = Readonly<Record<string, string | undefined>>

export const SANDBOX_MARKER = "HINACODE_SANDBOX"

// FIXME: sandboxes set up before the marker existed carry only boat.dev's own variable, and InstaBox sets none
export const inCloudSandbox = (env: Env = process.env) => Boolean(env[SANDBOX_MARKER] || env["BOAT_ID"])
