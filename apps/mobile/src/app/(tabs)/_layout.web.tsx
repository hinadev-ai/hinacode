import { Tabs } from "expo-router/tabs"
import { type ColorValue, Image, type ImageSourcePropType } from "react-native"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"

const tabIcon =
  (source: ImageSourcePropType) =>
  ({ color, size }: { color: ColorValue; size: number }) => (
    <Image source={source} tintColor={color} style={{ width: size, height: size }} />
  )

// FIXME: On web, NativeTabs renders a fixed pill at the top of the page that covers each screen's header.
export default function TabsLayout() {
  const theme = useTheme()
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.primary,
        tabBarInactiveTintColor: theme.textMuted,
        tabBarStyle: { backgroundColor: theme.background, borderTopColor: theme.border },
      }}
    >
      <Tabs.Screen
        name="(threads)"
        options={{
          title: copy("mobile_home_title"),
          tabBarButtonTestID: "threads-tab",
          tabBarIcon: tabIcon(require("../../../assets/images/tabs/threads.png")),
        }}
      />
      <Tabs.Screen
        name="pull-requests"
        options={{
          title: copy("mobile_overview_pull_requests"),
          tabBarButtonTestID: "pull-requests-tab",
          tabBarIcon: tabIcon(require("../../../assets/images/tabs/pull-requests.png")),
        }}
      />
      <Tabs.Screen
        name="artifacts"
        options={{
          title: copy("mobile_artifacts_title"),
          tabBarButtonTestID: "artifacts-tab",
          tabBarIcon: tabIcon(require("../../../assets/images/tabs/artifacts.png")),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: copy("mobile_settings_title"),
          tabBarButtonTestID: "settings-tab",
          tabBarIcon: tabIcon(require("../../../assets/images/tabs/settings.png")),
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: copy("mobile_search_title"),
          tabBarButtonTestID: "search-tab",
          tabBarIcon: tabIcon(require("../../../assets/images/tabs/search.png")),
        }}
      />
    </Tabs>
  )
}
