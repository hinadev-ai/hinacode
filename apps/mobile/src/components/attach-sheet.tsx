import { ActionRow, Sheet } from "@/components/sheet"
import { copy } from "@/lib/copy"

export type AttachSource = "photos" | "files"

export function AttachSheet({
  open,
  onClose,
  onChoose,
}: {
  open: boolean
  onClose: () => void
  onChoose: (source: AttachSource) => void
}) {
  return (
    <Sheet title={copy("mobile_composer_attach")} open={open} onClose={onClose} fit>
      <ActionRow
        testID="attach-photos"
        label={copy("mobile_composer_attach_photos")}
        icon="Image"
        onPress={() => onChoose("photos")}
      />
      <ActionRow
        testID="attach-files"
        label={copy("mobile_composer_attach_files")}
        icon="File"
        onPress={() => onChoose("files")}
      />
    </Sheet>
  )
}
