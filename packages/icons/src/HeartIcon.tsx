import { Path, Svg, type IconProps } from "./primitives"

export function HeartIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <Path d="M12 20l-7.4-7.4a4.6 4.6 0 0 1 6.5-6.5l.9.9.9-.9a4.6 4.6 0 0 1 6.5 6.5Z" />
    </Svg>
  )
}
