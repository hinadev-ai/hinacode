import { noHardcodedCopy } from "./noHardcodedCopy.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-hardcoded-copy", noHardcodedCopy, {
  valid: [
    `<Button>{m.pr_comment_submit()}</Button>`,
    `<span aria-label={m.close()}>·</span>`,
    `<kbd>⌘K</kbd>`,
    `<span>{count} / {total}</span>`,
    `<input type="text" name="title" />`,
    `<p>{m.run()} <code>gh auth login</code></p>`,
    `<input placeholder="https://relay.example.com" />`,
    `<input placeholder="/path/to/worktrees" />`,
  ],
  invalid: [
    { code: `<Button>Approve</Button>`, errors: [{ messageId: "hardcodedCopy", data: { text: "Approve" } }] },
    { code: `<button aria-label="Close panel" />`, errors: 1 },
    { code: `<input placeholder={"Search threads"} />`, errors: 1 },
    { code: `<p>没有线程</p>`, errors: 1 },
  ],
})
