import { type RefObject, useEffect } from "react"
import type { Artifact } from "../../../shared/artifact.ts"
import {
  DATA_REFUSAL,
  dataChanged,
  dataFailure,
  dataReply,
  type DataRequest,
  decodeDataRequest,
  refusedDataRequest,
} from "../../../shared/artifactData.ts"
import { callPromise, onPushEvent, RpcError } from "../../lib/rpc.ts"

const errorsForThePage = new Set(["ArtifactDataError", "NotFoundError"])

const failureText = (error: unknown) =>
  error instanceof RpcError && errorsForThePage.has(error.tag) ? error.message : "Artifact data is unavailable."

const answer = async ({ id, environmentId }: Artifact, { type: _type, request, ...call }: DataRequest) => {
  const options = { environment: environmentId }
  try {
    if (call.op === "read") {
      const { op: _op, ...filter } = call
      return dataReply(request, await callPromise("artifacts.readData", { id, ...filter }, options))
    }
    const { op, ...write } = call
    const result = await callPromise(
      "artifacts.writeData",
      { id, ...write, ...(op === "remove" && { remove: true }) },
      options,
    )
    switch (result.type) {
      case "written":
        return dataReply(request, result.record)
      case "removed":
        return dataReply(request, null)
      case "conflict":
        return dataFailure(
          request,
          result.current === null
            ? "The record does not exist."
            : `The record is at version ${result.current.version}.`,
          result.current,
        )
    }
  } catch (error) {
    return dataFailure(request, failureText(error))
  }
}

export function useArtifactData(frame: RefObject<HTMLIFrameElement | null>, artifact: Artifact) {
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const page = frame.current?.contentWindow
      if (event.source === null || event.source !== page) return
      const request = decodeDataRequest(event.data)
      if (request !== undefined) return void answer(artifact, request).then((reply) => page.postMessage(reply, "*"))
      const refused = refusedDataRequest(event.data)
      if (refused !== undefined) page.postMessage(dataFailure(refused, DATA_REFUSAL), "*")
    }
    window.addEventListener("message", listener)
    const stop = onPushEvent((event) => {
      if (event.type === "artifact.data" && event.id === artifact.id)
        frame.current?.contentWindow?.postMessage(dataChanged(), "*")
    })
    return () => {
      window.removeEventListener("message", listener)
      stop()
    }
  }, [frame, artifact])
}
