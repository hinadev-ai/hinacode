import type { Attachment } from "../../shared/domain.ts"
import { isLocalFile, localFile, type OutboxFile } from "../../shared/outbox.ts"
import { callPromise } from "./rpc.ts"

const files = new Map<string, OutboxFile>()

export const localFileUrl = ({ path }: Pick<Attachment, "path">) => files.get(path)?.dataUrl

export const holdLocalFile = (file: OutboxFile): Attachment => {
  const attachment = localFile(crypto.randomUUID(), file)
  files.set(attachment.path, file)
  return attachment
}

export const splitLocalFiles = (attachments: ReadonlyArray<Attachment>) => ({
  attachments: attachments.filter((attachment) => !isLocalFile(attachment)),
  files: attachments.flatMap(({ path }) => files.get(path) ?? []),
})

export const dropLocalFiles = (attachments: ReadonlyArray<Attachment>) => {
  for (const { path } of attachments) files.delete(path)
}

export const stageLocalFiles = (threadId: string, attachments: ReadonlyArray<Attachment>) =>
  Promise.all(
    attachments.map((attachment) => {
      const source = files.get(attachment.path)
      return source === undefined ? attachment : callPromise("attachments.stage", { threadId, source })
    }),
  )
