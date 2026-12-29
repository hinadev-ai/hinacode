import { Circle, Path, Svg, type IconProps } from "./primitives"

export function CoinIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Circle cx="12" cy="12" r="9" />
      <Path d="M14.25 10a1.25 1.25 0 0 0-1.25-1.25h-1.4a1.625 1.625 0 0 0 0 3.25h.8a1.625 1.625 0 0 1 0 3.25H11A1.25 1.25 0 0 1 9.75 14M12 7v1.5M12 15.5V17" />
    </Svg>
  )
}
