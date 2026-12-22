import { noViewportBreakpoint } from "./noViewportBreakpoint.ts"
import { ruleTester } from "./ruleTester.ts"

ruleTester.run("no-viewport-breakpoint", noViewportBreakpoint, {
  valid: [
    `<div className="@container @md:flex @max-md:hidden" />`,
    `<div className="@min-[48rem]:pe-70 hover:bg-muted data-[open=true]:block" />`,
    `<div className="text-md max-w-3xl min-w-0" />`,
    `<div className="[@media(hover:none)]:pointer-events-none" />`,
  ],
  invalid: [
    {
      code: `<div className="hidden md:block" />`,
      errors: [{ messageId: "viewportBreakpoint", data: { utility: "md:block" } }],
    },
    { code: `<div className="sm:items-center max-lg:hidden" />`, errors: 2 },
    { code: `<div className="min-[40rem]:flex" />`, errors: 1 },
    { code: `<div className="[@media(width>=40rem)]:flex" />`, errors: 1 },
    { code: `<div className={cn("flex", wide && "xl:gap-4")} />`, errors: 1 },
  ],
})
