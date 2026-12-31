import type { PushEvent, RpcMethod } from "./contract.ts"
import type { Entity } from "./routes.ts"

const key = (entity: Entity, id: string) => `${entity}:${id}`

export const makeOwners = () => {
  const index = new Map<string, string>()
  return {
    teach: (environmentId: string, entity: Entity, id: string) => void index.set(key(entity, id), environmentId),
    owner: (entity: Entity, id: string): string | undefined => index.get(key(entity, id)),
    forget: (environmentId: string) => {
      for (const [entry, owner] of index) if (owner === environmentId) index.delete(entry)
    },
  }
}

export type Owners = ReturnType<typeof makeOwners>

type Teach = (entity: Entity, id: unknown) => void

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined

const each = (value: unknown, learn: (item: unknown) => void) => {
  if (Array.isArray(value)) value.forEach(learn)
  else learn(value)
}

const learnProject = (teach: Teach) => (project: unknown) => {
  teach("project", field(project, "id"))
  teach("root", field(project, "rootPath"))
}
const learnWorktree = (teach: Teach) => (worktree: unknown) => {
  teach("worktree", field(worktree, "id"))
  teach("root", field(worktree, "path"))
}
const learnId = (teach: Teach, entity: Entity) => (item: unknown) => teach(entity, field(item, "id"))

export const learnFromAnswer = (
  owners: Owners,
  environmentId: string,
  method: RpcMethod,
  payload: unknown,
  result: unknown,
) => {
  const teach: Teach = (entity, id) => {
    if (typeof id === "string") owners.teach(environmentId, entity, id)
  }
  switch (method) {
    case "projects.list":
    case "projects.create":
    case "projects.createBot":
    case "projects.clone":
    case "projects.update":
      return each(result, learnProject(teach))
    case "threads.list":
    case "threads.sidechats":
    case "threads.create":
    case "threads.draft":
    case "threads.update":
    case "threads.archive":
    case "threads.unarchive":
    case "threads.settle":
    case "threads.unsettle":
    case "threads.regenerateTitle":
    case "threads.sidechat":
      return each(result, learnId(teach, "thread"))
    case "threads.reset":
      learnId(teach, "thread")(field(result, "thread"))
      return learnId(teach, "thread")(field(result, "archived"))
    case "worktrees.list":
    case "worktrees.create":
      return each(result, learnWorktree(teach))
    case "terminal.open":
    case "terminal.list":
      return each(result, learnId(teach, "terminal"))
    case "routines.list":
    case "routines.create":
    case "routines.update":
      return each(result, learnId(teach, "routine"))
    case "pipelines.list":
    case "pipelines.create":
    case "pipelines.update":
      return each(result, learnId(teach, "pipeline"))
    case "pipelines.run":
    case "pipelines.runs":
    case "pipelines.attention":
    case "pipelines.getRun":
    case "pipelines.decide":
    case "pipelines.cancelRun":
    case "pipelines.resumeRun":
      return each(result, (item) => {
        teach("pipelineRun", field(item, "id"))
        teach("pipeline", field(item, "pipelineId"))
        teach("thread", field(item, "threadId"))
      })
    case "artifacts.list":
    case "artifacts.createDocument":
    case "artifacts.createWhiteboard":
    case "artifacts.createSheet":
    case "artifacts.importSheet":
      return each(result, learnId(teach, "artifact"))
    case "threads.transcript":
      for (const name of ["approvals", "questions", "secretRequests"])
        each(field(result, name), learnId(teach, "request"))
      return
    case "vm.screen.open":
      return teach("stream", field(payload, "streamId"))
  }
}

export const learnFromPush = (owners: Owners, environmentId: string, event: PushEvent) => {
  const teach = (entity: Entity, id: string | null) => {
    if (id !== null) owners.teach(environmentId, entity, id)
  }
  switch (event.type) {
    case "thread.updated":
      return teach("thread", event.thread.id)
    case "worktree.updated":
      teach("worktree", event.worktree.id)
      return teach("root", event.worktree.path)
    case "terminal.data":
    case "terminal.exited":
      return teach("terminal", event.id)
    case "terminal.updated":
      return teach("terminal", event.session.id)
    case "routine.run":
      teach("routine", event.run.routineId)
      return teach("thread", event.run.threadId)
    case "pipeline.run":
      teach("pipelineRun", event.run.id)
      teach("pipeline", event.run.pipelineId)
      return teach("thread", event.run.threadId)
    case "artifact.updated":
      return teach("artifact", event.artifact.id)
    case "artifact.feedback":
    case "artifact.data":
      return teach("artifact", event.id)
    case "thread.event":
      teach("thread", event.threadId)
      if (
        event.event.type === "approval_requested" ||
        event.event.type === "question_requested" ||
        event.event.type === "secret_requested"
      ) {
        teach("request", event.event.request.id)
      }
  }
}

const stampedAnswers: ReadonlySet<RpcMethod> = new Set<RpcMethod>([
  "projects.list",
  "projects.create",
  "projects.createBot",
  "projects.clone",
  "projects.update",
  "artifacts.list",
  "artifacts.createDocument",
  "artifacts.createWhiteboard",
  "artifacts.createSheet",
  "artifacts.importSheet",
])

const stamp = (result: unknown, environmentId: string): unknown =>
  Array.isArray(result)
    ? result.map((project) => stamp(project, environmentId))
    : typeof result === "object" && result !== null
      ? { ...result, environmentId }
      : result

export const nameMachines = (method: RpcMethod, result: unknown, name: string) =>
  method === "machines.list" && Array.isArray(result) ? result.map((machine) => ({ ...machine, name })) : result

export const stampEnvironment = (method: RpcMethod, result: unknown, environmentId: string) =>
  stampedAnswers.has(method) ? stamp(result, environmentId) : result

export const stampPush = (event: PushEvent, environmentId: string): PushEvent =>
  event.type === "artifact.updated" ? { ...event, artifact: { ...event.artifact, environmentId } } : event
