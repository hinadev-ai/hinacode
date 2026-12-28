import { StopCircleIcon, WarningIcon } from "@hinacode/icons"
import { cn } from "cn"
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx"

const ARMED_MS = 3000
const DOUBLE_CLICK_MS = 500

export const isLabelCollapsed = (label: HTMLElement | null) => label !== null && label.offsetWidth <= 1

interface VmStopButtonProps {
  readonly disabled: boolean
  readonly onStop: () => void
}

export function VmStopButton({ disabled, onStop }: VmStopButtonProps) {
  const [armedAt, setArmedAt] = useState<number | null>(null)
  const [hovered, setHovered] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const labelRef = useRef<HTMLSpanElement>(null)
  const armed = armedAt !== null
  const Icon = armed ? WarningIcon : StopCircleIcon

  useEffect(() => {
    if (armedAt === null) return
    const timer = setTimeout(() => setArmedAt(null), ARMED_MS)
    return () => clearTimeout(timer)
  }, [armedAt])

  // oxlint-disable hinacode/prefer-start-transition -- a transition would hold the armed state back until every pending async action in the app settles
  const press = (event: MouseEvent<HTMLElement>) => {
    if (armedAt === null) {
      setCollapsed(isLabelCollapsed(labelRef.current))
      setArmedAt(performance.now())
      return
    }
    if (event.detail > 1 || performance.now() - armedAt < DOUBLE_CLICK_MS) return
    setArmedAt(null)
    onStop()
  }
  // oxlint-enable hinacode/prefer-start-transition

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter" && event.repeat) event.preventDefault()
    if (event.key === "Escape" && armed) {
      event.preventDefault()
      event.stopPropagation()
      setArmedAt(null)
    }
  }

  return (
    <>
      <Tooltip
        open={collapsed && (armed || hovered)}
        onOpenChange={(open) => {
          setHovered(open)
          setCollapsed(isLabelCollapsed(labelRef.current))
        }}
      >
        <TooltipTrigger
          render={
            <Button
              variant={armed ? "destructive" : "ghost"}
              size="sm"
              disabled={disabled}
              onClick={press}
              onKeyDown={onKeyDown}
              onBlur={() => setArmedAt(null)}
              className="@max-xl/vm-controls:w-7 @max-xl/vm-controls:px-0"
            />
          }
        >
          <Icon aria-hidden />
          <span ref={labelRef} className="grid text-start @max-xl/vm-controls:sr-only">
            <span className={cn("col-start-1 row-start-1", armed && "invisible")}>{m.vm_stop()}</span>
            <span className={cn("col-start-1 row-start-1", !armed && "invisible")}>{m.vm_stop_confirm()}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{armed ? m.vm_stop_confirm() : m.vm_stop()}</TooltipContent>
      </Tooltip>
      <output className="sr-only">{armed && m.vm_stop_confirm()}</output>
    </>
  )
}
