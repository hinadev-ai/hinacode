import { Path, Svg, type IconProps } from "./primitives"

export function MegaphoneIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M4 10v4a1.5 1.5 0 0 0 1.5 1.5H8L18.5 20V4L8 8.5H5.5A1.5 1.5 0 0 0 4 10ZM8.5 15.5V20" />
    </Svg>
  )
}
