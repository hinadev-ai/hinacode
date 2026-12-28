import { locale } from "@/lib/copy"

const formatUnit = (value: number, unit: string, unitDisplay: "short" | "long" = "short") =>
  new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay }).format(Math.round(value * 10) / 10)

export function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return formatUnit(bytes / 1024 ** 3, "gigabyte")
  if (bytes >= 1024 ** 2) return formatUnit(bytes / 1024 ** 2, "megabyte")
  if (bytes >= 1024) return formatUnit(bytes / 1024, "kilobyte")
  return formatUnit(bytes, "byte", "long")
}
