import { noSyncZustandPersist } from "./noSyncZustandPersist.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-sync-zustand-persist", noSyncZustandPersist, {
  valid: [
    `import { createJSONStorage } from "zustand/middleware"
     const storage = createJSONStorage(() => debouncedStorage(localStorage, 250))`,
    `import { createJSONStorage } from "zustand/middleware"
     const storage = createJSONStorage(() => threadPartitionedStorage(localStorage, "items", owns))`,
  ],
  invalid: [
    {
      code: `import { createJSONStorage } from "zustand/middleware"
             const storage = createJSONStorage(() => localStorage)`,
      errors: [{ messageId: "syncPersist" }],
    },
    {
      code: `import { createJSONStorage } from "zustand/middleware"
             const storage = createJSONStorage(() => (isMain ? window.localStorage : notStored))`,
      errors: [{ messageId: "syncPersist" }],
    },
    {
      code: `import { persist } from "zustand/middleware"
             persist((set) => ({}), { name: "hinacode.foo" })`,
      errors: [{ messageId: "syncPersist" }],
    },
  ],
})
