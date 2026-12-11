import { cn } from "cn"
import { useEffect, useState } from "react"
import { toastError } from "../lib/errorMessage.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"
import { CheckIcon, CopyIcon } from "@hinacode/icons"

const iconSwap = "absolute inset-0 transition-[opacity,scale,filter] duration-200 ease-swap"
const iconShown = "opacity-100"
const iconHidden = "opacity-0 motion-safe:scale-25 motion-safe:blur-xs"

interface CopyButtonProps {
  readonly value: string
  readonly label: string
  readonly variant?: "ghost" | "outline"
  readonly size?: "icon-sm" | "icon-xs"
  readonly className?: string
}

export function CopyButton({ value, label, variant = "ghost", size = "icon-sm", className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const title = copied ? m.common_copied() : label
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={title}
      title={title}
      action={() => navigator.clipboard.writeText(value).then(() => setCopied(true), toastError)}
      className={className}
    >
      <span aria-hidden className={cn("relative", size === "icon-xs" ? "size-3" : "size-4")}>
        <CopyIcon className={cn(iconSwap, copied ? iconHidden : iconShown)} />
        <CheckIcon className={cn(iconSwap, "text-success", copied ? iconShown : iconHidden)} />
      </span>
      <output className="sr-only">{copied ? m.common_copied() : ""}</output>
    </Button>
  )
}
