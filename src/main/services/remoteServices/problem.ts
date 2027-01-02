import { Schema } from "effect"
import { RemoteServiceProblem } from "../../../shared/domain.ts"

export class RemoteServiceError extends Schema.TaggedError<RemoteServiceError>()("RemoteServiceError", {
  problem: RemoteServiceProblem,
  status: Schema.optionalKey(Schema.Number),
}) {
  override get message(): string {
    return this.problem
  }
}

export const failWith = (problem: RemoteServiceProblem): never => {
  throw new RemoteServiceError({ problem })
}
