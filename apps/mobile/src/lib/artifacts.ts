import { rpcFamily } from "./remote"

export const artifactsAtom = rpcFamily("artifacts.list", {
  refreshOn: (event) => event.type === "artifact.updated" || event.type === "artifact.removed",
})
