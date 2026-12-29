import { Circle, Path, Rect, sun, Svg, type IconProps } from "./primitives"

export function GameIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Rect x="2.5" y="6.5" width="19" height="11.5" rx="5.75" />
      <Path d="M8.5 10.25v4M6.5 12.25h4" />
      <Circle cx="16" cy="12.25" r="1.6" fill={sun} stroke="none" />
    </Svg>
  )
}
