import { Path, Rect, Svg, type IconProps } from "./primitives"

export const tableIconShape = (
  <>
    <Rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <Path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10" />
  </>
)

export function TableIcon(props: IconProps) {
  return <Svg {...props}>{tableIconShape}</Svg>
}
