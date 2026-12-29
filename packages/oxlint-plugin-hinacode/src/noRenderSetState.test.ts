import { noRenderSetState } from "./noRenderSetState.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-render-set-state", noRenderSetState, {
  valid: [
    `import { useEffect, useState } from "react"
     function Counter({ initial }: { initial: number }) {
       const [count, setCount] = useState(initial)
       useEffect(() => { setCount(initial) }, [initial])
       return <button onClick={() => setCount((n) => n + 1)}>{count}</button>
     }`,
  ],
  invalid: [
    {
      code: `import { useState } from "react"
             function Counter({ value }: { value: number }) {
               const [prev, setPrev] = useState(value)
               if (value !== prev) setPrev(value)
               return <div>{prev}</div>
             }`,
      errors: [{ messageId: "renderSetState" }],
    },
    {
      code: `import { useState } from "react"
             function useSynced(value: string) {
               const [state, setState] = useState(value)
               if (state !== value) {
                 setState(value)
               }
               return state
             }`,
      errors: [{ messageId: "renderSetState" }],
    },
  ],
})
