import { defineRule, type ESTree } from "@oxlint/plugins"

const SYNC_FS_METHODS = new Set([
  "readFileSync",
  "writeFileSync",
  "existsSync",
  "readdirSync",
  "statSync",
  "lstatSync",
  "mkdirSync",
  "rmSync",
  "rmdirSync",
  "unlinkSync",
  "renameSync",
  "copyFileSync",
  "appendFileSync",
  "chmodSync",
])

const syncFsName = (node: ESTree.CallExpression): string | null => {
  const { callee } = node
  if (callee.type === "Identifier" && SYNC_FS_METHODS.has(callee.name)) return callee.name
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier" &&
    SYNC_FS_METHODS.has(callee.property.name)
  ) {
    return callee.property.name
  }
  return null
}

export const noSyncFsInService = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow synchronous node:fs calls in main-process services and remote handlers." },
    messages: {
      syncFs:
        "`{{method}}` blocks the main-process event loop. Use `node:fs/promises` instead, or disable this rule with a justification if synchronous I/O is required.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const method = syncFsName(node)
        if (method) context.report({ node, messageId: "syncFs", data: { method } })
      },
    }
  },
})
