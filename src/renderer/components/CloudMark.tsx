import { type Cloud, needsYou, useCloudStateText } from "../lib/environments.ts"
import { isSwitchedOff } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { CloudIcon, CloudOffIcon } from "@hinacode/icons"

export function CloudMark({ cloud, id, className }: { cloud: Cloud; id?: string; className: string }) {
  const state = useCloudStateText(cloud)
  const label =
    state === null
      ? m.environment_on({ environment: cloud.name })
      : m.environment_on_state({ environment: cloud.name, state })
  const Icon = state === null || isSwitchedOff(cloud.status) ? CloudIcon : CloudOffIcon
  return (
    <span
      title={label}
      data-needs-you={needsYou(cloud)}
      className="flex shrink-0 items-center text-muted-foreground data-[needs-you=true]:text-attention"
    >
      <Icon aria-hidden className={className} />
      <span id={id} className="sr-only">
        {label}
      </span>
    </span>
  )
}
