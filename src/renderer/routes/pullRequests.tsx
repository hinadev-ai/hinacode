import { useNavigate, useSearch } from "@tanstack/react-router"
import { PullRequestsPage } from "../components/pullRequest/PullRequestsPage.tsx"

export function PullRequestsRoute() {
  const { url } = useSearch({ from: "/pull-requests" })
  const navigate = useNavigate({ from: "/pull-requests" })
  return (
    <PullRequestsPage
      url={url}
      onSelect={(next) => void navigate({ search: next === undefined ? {} : { url: next }, replace: true })}
    />
  )
}
