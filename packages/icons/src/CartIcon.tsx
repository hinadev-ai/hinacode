import { Circle, Path, sun, Svg, type IconProps } from "./primitives"

export function CartIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M3 4h2.2l2.3 11.5h10L20 8H6" />
      <Circle cx="9" cy="20" r="1.6" fill={sun} stroke="none" />
      <Circle cx="16" cy="20" r="1.6" fill={sun} stroke="none" />
    </Svg>
  )
}
