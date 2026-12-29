import { noLayoutReadInSnapshot } from "./noLayoutReadInSnapshot.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-layout-read-in-snapshot", noLayoutReadInSnapshot, {
  valid: [
    `import { useEffect } from "react"
     function Box({ el }: { el: HTMLElement | null }) {
       useEffect(() => {
         if (el) void el.getBoundingClientRect()
       }, [el])
       return <div />
     }`,
    `function Box({ el }: { el: HTMLElement | null }) {
       const onClick = () => el?.offsetWidth
       return <button onClick={onClick} />
     }`,
    `import { useSyncExternalStore } from "react"
     let cached = 0
     const getSnapshot = () => cached
     function Box() {
       return <div>{useSyncExternalStore(() => () => {}, getSnapshot)}</div>
     }`,
  ],
  invalid: [
    {
      code: `import { useSyncExternalStore } from "react"
             function Box({ el }: { el: HTMLElement }) {
               const font = useSyncExternalStore(() => () => {}, () => getComputedStyle(el).fontSize)
               return <div>{font}</div>
             }`,
      errors: [{ messageId: "snapshot" }],
    },
    {
      code: `import { useSyncExternalStore } from "react"
             const readWidth = () => document.body.clientWidth
             function Box() {
               const width = useSyncExternalStore(() => () => {}, readWidth)
               return <div>{width}</div>
             }`,
      errors: [{ messageId: "snapshot" }],
    },
    {
      code: `import { useSyncExternalStore } from "react"
             const readStyle = () => getComputedStyle(document.documentElement).color
             const getSnapshot = () => JSON.stringify(readStyle())
             function Box() {
               const theme = useSyncExternalStore(() => () => {}, getSnapshot)
               return <div>{theme}</div>
             }`,
      errors: [{ messageId: "snapshot" }],
    },
    {
      code: `import { useSyncExternalStore } from "react"
             const readWidth = (el: HTMLElement) => el.clientWidth
             function Box({ items }: { items: HTMLElement[] }) {
               const widths = useSyncExternalStore(() => () => {}, () => items.map((el) => readWidth(el)).join(","))
               return <div>{widths}</div>
             }`,
      errors: [{ messageId: "snapshot" }],
    },
    {
      code: `function Box({ el }: { el: HTMLElement }) {
               const rect = el.getBoundingClientRect()
               return <div>{rect.width}</div>
             }`,
      errors: [{ messageId: "render" }],
    },
    {
      code: `function useBoxWidth(el: HTMLElement) {
               return el.offsetWidth + el.scrollHeight
             }`,
      errors: [{ messageId: "render" }, { messageId: "render" }],
    },
  ],
})
