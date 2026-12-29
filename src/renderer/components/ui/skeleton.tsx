import type { ComponentProps } from "react"
import { cn } from "cn"
import { observeVisibleAnimation } from "../../lib/visibleAnimation.ts"

function Skeleton({ className, ref, ...props }: ComponentProps<"div">) {
  return (
    <div
      ref={ref ?? observeVisibleAnimation}
      data-slot="skeleton"
      aria-hidden
      className={cn("animate-pulse rounded-md bg-muted motion-reduce:animate-none", className)}
      {...props}
    />
  )
}

const rowKeys = ["a", "b", "c", "d", "e"] as const

function SkeletonList({
  label,
  rows = 3,
  rowClassName,
  className,
}: {
  label: string
  rows?: 1 | 2 | 3 | 4 | 5
  rowClassName?: string
  className?: string
}) {
  return (
    <output aria-label={label} className={cn("flex animate-reveal flex-col gap-2", className)}>
      {rowKeys.slice(0, rows).map((key) => (
        <Skeleton key={key} className={rowClassName} />
      ))}
    </output>
  )
}

export { Skeleton, SkeletonList }
