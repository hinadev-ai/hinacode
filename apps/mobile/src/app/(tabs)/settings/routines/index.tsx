import { router, Stack, useLocalSearchParams } from "expo-router"
import { isIOS } from "@/components/glass"
import { RoutineList } from "@/components/routine-list"
import { RoutineScreenMessage } from "@/components/routine-screen-message"
import { IconButton } from "@/components/ui"
import { useConnection } from "@/lib/connection"
import { copy } from "@/lib/copy"

const createRoutine = (server: string) => router.push({ pathname: "/settings/routines/new", params: { server } })

export default function RoutinesScreen() {
  const { server: serverId } = useLocalSearchParams<{ server: string }>()
  const server = useConnection((state) => state.servers.find((candidate) => candidate.id === serverId))
  const shown = server !== undefined
  return (
    <>
      <Stack.Screen
        options={{
          title: copy("mobile_routines_title"),
          headerRight: isIOS || !shown ? undefined : () => <NewRoutineButton server={serverId} />,
        }}
      />
      {isIOS && shown && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="plus"
            accessibilityLabel={copy("routines_new")}
            onPress={() => createRoutine(serverId)}
          />
        </Stack.Toolbar>
      )}
      {shown ? (
        <RoutineList server={server} />
      ) : (
        <RoutineScreenMessage icon="CloudOff" title={copy("mobile_connection_server_gone")} />
      )}
    </>
  )
}

function NewRoutineButton({ server }: { server: string }) {
  return (
    <IconButton
      testID="routine-new"
      icon="Plus"
      accessibilityLabel={copy("routines_new")}
      onPress={() => createRoutine(server)}
    />
  )
}
