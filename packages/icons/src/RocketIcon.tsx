import { Circle, Path, sun, Svg, type IconProps } from "./primitives"

export function RocketIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M12 3a10 10 0 0 1 4 8v5.5H8V11a10 10 0 0 1 4-8ZM8 12.5l-3.5 3V19L8 16.5M16 12.5l3.5 3V19L16 16.5M12 19.5V21" />
      <Circle cx="12" cy="10.5" r="1.6" fill={sun} stroke="none" />
    </Svg>
  )
}
