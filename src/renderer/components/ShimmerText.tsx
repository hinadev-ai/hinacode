import { observeSharedVisibleAnimation } from "../lib/visibleAnimation.ts"
import { cn } from "../lib/utils.ts"

export function ShimmerText({
  text,
  className,
  as: Element = "p",
}: {
  text: string
  className?: string
  as?: "p" | "span"
}) {
  return (
    <Element ref={observeSharedVisibleAnimation} data-text={text} className={cn("text-shimmer", className)}>
      {text}
    </Element>
  )
}
