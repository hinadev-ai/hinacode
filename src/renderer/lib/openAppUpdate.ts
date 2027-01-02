import { useUi } from "../stores/ui.ts"
import { toastError } from "./errorMessage.ts"
import { callPromise } from "./rpc.ts"

export const openAppUpdate = () => {
  useUi.getState().setUpdateOpen(true)
  void callPromise("updates.check", undefined).catch(toastError)
}
