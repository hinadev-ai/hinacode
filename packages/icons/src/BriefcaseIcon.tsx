import { Path, Rect, Svg, type IconProps } from "./primitives"

export function BriefcaseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Rect x="3.5" y="7.5" width="17" height="12.5" rx="2.5" />
      <Path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3.5 13h17" />
    </Svg>
  )
}
