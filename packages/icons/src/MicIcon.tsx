import { Path, Rect, Svg, type IconProps } from "./primitives"

export function MicIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Rect x="8.5" y="2.5" width="7" height="12" rx="3.5" />
      <Path d="M4.5 11a7.5 7.5 0 0 0 15 0" />
      <Path d="M12 18.5v3" />
    </Svg>
  )
}
