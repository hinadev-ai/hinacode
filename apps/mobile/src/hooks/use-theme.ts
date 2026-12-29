import { createContext, use } from "react"
import { useColorScheme } from "react-native"
import { Colors, type Palette } from "@/constants/theme"
import { usePreferences } from "@/stores/preferences"

export type Scheme = "light" | "dark"

export function useScheme(): Scheme {
  const system = useColorScheme()
  const appearance = usePreferences((state) => state.appearance)
  if (appearance !== "system") return appearance
  return system === "dark" ? "dark" : "light"
}

export const ThemeContext = createContext<Record<Scheme, Palette>>(Colors)

export function useTheme(): Palette {
  return use(ThemeContext)[useScheme()]
}
