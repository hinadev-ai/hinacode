import { useSearch } from "@tanstack/react-router"
import { BotsPage } from "../components/bots/BotsPage.tsx"

export function BotsRoute() {
  const { bot } = useSearch({ from: "/bots" })
  return <BotsPage botId={bot} />
}
