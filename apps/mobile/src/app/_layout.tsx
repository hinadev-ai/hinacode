import { DarkTheme, DefaultTheme, enableLegacyHeaderAppearance, Stack, ThemeProvider } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { type ReactNode, useEffect } from "react"
import { Appearance, Platform, StyleSheet, View } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { useReducedMotion } from "react-native-reanimated"
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context"
import { ConnectionProvider } from "@/components/connection-provider"
import { largeTitle } from "@/components/glass"
import { Notifier } from "@/components/notifier"
import { SideRail } from "@/components/side-rail"
import { ThreadSidebar } from "@/components/thread-sidebar"
import { measureSideRail, SideRailContext } from "@/hooks/use-side-rail"
import { useSplitLayout } from "@/hooks/use-split-layout"
import { useScheme, useTheme } from "@/hooks/use-theme"
import { useConnection } from "@/lib/connection"
import { isIOS } from "@/components/glass"
import { copy } from "@/lib/copy"
import { usePreferences } from "@/stores/preferences"

export const unstable_settings = { anchor: "(tabs)" }

// FIXME: Expo Router 58 lays iOS 26 screens under a translucent header, which would cover the fixed top content of the thread, file and pull request screens.
enableLegacyHeaderAppearance()

export default function RootLayout() {
  const scheme = useScheme()
  const theme = useTheme()
  const appearance = usePreferences((state) => state.appearance)
  const base = scheme === "dark" ? DarkTheme : DefaultTheme

  // FIXME: Native alerts, switches and the keyboard follow the app's appearance only through this override.
  useEffect(() => {
    if (Platform.OS !== "web") Appearance.setColorScheme(appearance === "system" ? "unspecified" : appearance)
  }, [appearance])

  return (
    <GestureHandlerRootView style={styles.detail}>
      <ThemeProvider
        value={{
          ...base,
          colors: {
            ...base.colors,
            primary: theme.primary,
            background: theme.background,
            card: theme.background,
            text: theme.text,
            border: theme.border,
          },
        }}
      >
        <StatusBar style={scheme === "dark" ? "light" : "dark"} />
        <ConnectionProvider>
          <Routes />
          <Notifier />
        </ConnectionProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  )
}

// FIXME: Without a presentation, iOS opens a screen above the thread sheet as a modal and drops its title when the sheet leaves.
const page = { title: "", presentation: "card" } as const

function Routes() {
  const paired = useConnection((state) => state.paired)
  const split = useSplitLayout() && paired
  const reduced = useReducedMotion()
  const rail = measureSideRail(useSafeAreaInsets())
  return (
    <SideRailContext value={rail}>
      <View style={styles.split}>
        {split && <ThreadSidebar />}
        <View style={styles.detail}>
          <Stack
            screenOptions={{
              headerShadowVisible: false,
              headerBackButtonDisplayMode: "minimal",
              animation: reduced ? "fade" : "default",
            }}
            screenLayout={SideSafeArea}
          >
            <Stack.Protected guard={paired}>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="thread/[id]/index" options={{ ...page, animation: split ? "none" : undefined }} />
              <Stack.Screen name="thread/[id]/file" options={page} />
              <Stack.Screen name="thread/[id]/attachment" options={page} />
              <Stack.Screen name="thread/[id]/pull-request" options={page} />
              <Stack.Screen name="thread/[id]/subagent" options={page} />
              <Stack.Screen name="thread/[id]/document" options={page} />
              <Stack.Screen name="thread/[id]/artifact" options={page} />
              <Stack.Screen name="thread/[id]/note" options={page} />
              <Stack.Screen name="thread/[id]/panel" options={page} />
              <Stack.Screen
                name="thread/[id]/chat"
                options={{
                  presentation: isIOS ? "formSheet" : "modal",
                  headerShown: false,
                  sheetAllowedDetents: [0.5, 1],
                  sheetGrabberVisible: true,
                }}
              />
              <Stack.Screen name="thread/[id]/vm" options={page} />
              <Stack.Screen name="find" options={{ title: copy("mobile_search_title") }} />
              <Stack.Screen
                name="project/create"
                options={{ title: copy("bot_dialog_title"), presentation: "modal" }}
              />
              <Stack.Screen
                name="project/new"
                options={{ title: copy("mobile_project_new_title"), presentation: "modal" }}
              />
            </Stack.Protected>
            <Stack.Protected guard={!paired}>
              <Stack.Screen name="connect" options={{ title: copy("mobile_connect_title"), ...largeTitle }} />
            </Stack.Protected>
          </Stack>
          {paired && <SideRail />}
        </View>
      </View>
    </SideRailContext>
  )
}

function SideSafeArea({ children }: { children: ReactNode }) {
  return (
    <SafeAreaView edges={["left", "right"]} style={styles.detail}>
      {children}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  split: { flex: 1, flexDirection: "row" },
  detail: { flex: 1 },
})
