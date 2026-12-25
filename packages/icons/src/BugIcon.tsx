import { Path, Rect, Svg, type IconProps } from "./primitives"

export function BugIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Rect x="7.5" y="8" width="9" height="12.5" rx="4.5" />
      <Path d="M9 4l1.5 2.5M15 4l-1.5 2.5M7.5 12L4 10M16.5 12L20 10M7.5 16.5L4 18.5M16.5 16.5l3.5 2M12 12.5v4" />
    </Svg>
  )
}
