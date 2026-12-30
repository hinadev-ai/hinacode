import { noSyncFsInService } from "./noSyncFsInService.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-sync-fs-in-service", noSyncFsInService, {
  valid: [
    `import { readFile } from "node:fs/promises"
     export const load = (path: string) => readFile(path, "utf8")`,
    `const syncData = () => 42
     syncData()`,
  ],
  invalid: [
    {
      code: `import { readFileSync } from "node:fs"
             export const load = (path: string) => readFileSync(path, "utf8")`,
      errors: [{ messageId: "syncFs" }],
    },
    {
      code: `import * as fs from "node:fs"
             export const check = (path: string) => fs.existsSync(path) && fs.statSync(path).isFile()`,
      errors: [{ messageId: "syncFs" }, { messageId: "syncFs" }],
    },
    {
      code: `export const write = (path: string, data: string) => {
               writeFileSync(path, data)
               return readdirSync(path)
             }`,
      errors: [{ messageId: "syncFs" }, { messageId: "syncFs" }],
    },
  ],
})
