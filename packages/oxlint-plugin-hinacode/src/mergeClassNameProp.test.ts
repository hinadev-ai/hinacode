import { mergeClassNameProp } from "./mergeClassNameProp.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("merge-classname-prop", mergeClassNameProp, {
  valid: [
    `<div className={cn("flex h-7", className)} />`,
    '<div className={`flex ${open ? "h-7" : "h-6"}`} />',
    `<div className={className} />`,
  ],
  invalid: [
    { code: "<div className={`mx-2 flex h-7 ${className}`} />", errors: [{ messageId: "concatenated" }] },
    { code: "<ul className={`flex ${props.className}`} />", errors: 1 },
    { code: `<span className={"relative " + className} />`, errors: 1 },
  ],
})
