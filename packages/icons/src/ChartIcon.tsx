import { Path, Svg, type IconProps } from "./primitives"

export function ChartIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M4 4v14.5A1.5 1.5 0 0 0 5.5 20h15M9 15.5v-3M13.5 15.5V8M18 15.5v-5" />
    </Svg>
  )
}
