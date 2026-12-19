import { cn } from "cn"
import type { ReactNode } from "react"
import type { ThemeId } from "../../shared/domain.ts"
import { isNeutralTheme, useTheme } from "../lib/appearance.ts"

export function ThemeScope({ id, className, children }: { id: ThemeId; className?: string; children: ReactNode }) {
  const theme = useTheme(id)
  return (
    <div
      data-theme={isNeutralTheme(theme.id) ? (theme.scheme === "light" ? "light" : undefined) : theme.id}
      aria-hidden
      className={cn(theme.scheme === "dark" && "dark", className)}
    >
      {children}
    </div>
  )
}

export function ThemeSwatch({ id }: { id: ThemeId }) {
  return (
    <ThemeScope id={id} className="flex h-4 w-7 overflow-hidden rounded-sm bg-background ring-1 ring-foreground/15">
      <span className="w-2 border-r border-border bg-sidebar" />
      <span className="flex flex-1 flex-col justify-center gap-0.5 px-1">
        <span className="h-0.5 w-full rounded-full bg-foreground/80" />
        <span className="h-0.5 w-2/3 rounded-full bg-primary" />
      </span>
    </ThemeScope>
  )
}
