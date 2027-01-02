import { noJsonStringifyInRender } from "./noJsonStringifyInRender.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-json-stringify-in-render", noJsonStringifyInRender, {
  valid: [
    `function Button({ data }: { data: unknown }) {
       const onClick = () => navigator.clipboard.writeText(JSON.stringify(data))
       return <button onClick={onClick} />
     }`,
    `const serialize = (data: unknown) => JSON.stringify(data)`,
  ],
  invalid: [
    {
      code: `function Preview({ data }: { data: unknown }) {
               return <pre>{JSON.stringify(data, null, 2)}</pre>
             }`,
      errors: [{ messageId: "jsonStringify" }],
    },
    {
      code: `function useKey(parts: readonly string[]) {
               return JSON.stringify(parts)
             }`,
      errors: [{ messageId: "jsonStringify" }],
    },
  ],
})
