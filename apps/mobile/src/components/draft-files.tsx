import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { Spinner } from "@/components/motion"
import { HIT, radius } from "@/constants/theme"
import { useScheme, useTheme } from "@/hooks/use-theme"
import { uploadFile } from "@/lib/attach-files"
import { copy } from "@/lib/copy"
import { dimOnPress } from "@/lib/dim-on-press"
import { draftFileUri } from "@/lib/draft-file-store"
import { entryIcon, fileKind } from "@/lib/file-kinds"
import { formatBytes } from "@/lib/format-bytes"
import { type DraftFile, useDrafts } from "@/stores/drafts"

const TILE = 56
const ACTION = 32
const ACTION_SLOP = { top: (HIT - ACTION) / 2, bottom: (HIT - ACTION) / 2 }

export function DraftFiles({ threadId, files }: { threadId: string; files: readonly DraftFile[] }) {
  return (
    <ScrollView
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.files}
    >
      {files.map((file) => {
        const props = {
          file,
          onRemove: () => useDrafts.getState().removeFile(threadId, file.id),
          onRetry: () => void uploadFile(threadId, file),
        }
        const thumbnail = file.saved && fileKind(file.name, file.mime) === "image"
        return thumbnail ? <ImageTile key={file.id} {...props} /> : <FileChip key={file.id} {...props} />
      })}
    </ScrollView>
  )
}

type ItemProps = { file: DraftFile; onRemove: () => void; onRetry: () => void }

function ImageTile({ file, onRemove, onRetry }: ItemProps) {
  const theme = useTheme()
  const scheme = useScheme()
  const outline = scheme === "dark" ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)"
  return (
    <View testID="composer-image">
      <View style={styles.imageFrame}>
        <Image
          source={{ uri: draftFileUri(file) }}
          accessibilityLabel={file.name}
          style={[styles.image, { backgroundColor: theme.surfaceStrong }]}
        />
        <View style={[styles.imageOutline, { borderColor: file.upload === "failed" ? theme.danger : outline }]} />
        {file.upload === "uploading" && (
          <View style={styles.imageStatus}>
            <View style={[styles.badge, { backgroundColor: theme.card }]}>
              <Spinner size={16} color={theme.text} />
            </View>
          </View>
        )}
        {file.upload === "failed" && (
          <Pressable
            testID="composer-file-retry"
            accessibilityRole="button"
            accessibilityLabel={copy("mobile_composer_retry_file", { name: file.name })}
            onPress={onRetry}
            style={dimOnPress(styles.imageStatus)}
          >
            <View style={[styles.badge, { backgroundColor: theme.card }]}>
              <Icon name="Refresh" size={16} color={theme.danger} />
            </View>
          </Pressable>
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_composer_remove_image", { name: file.name })}
        onPress={onRemove}
        hitSlop={12}
        style={dimOnPress(styles.removeImage)}
      >
        <Icon name="XCircleFill" size={20} color={theme.text} />
      </Pressable>
    </View>
  )
}

function FileChip({ file, onRemove, onRetry }: ItemProps) {
  const theme = useTheme()
  const { name, bytes, upload } = file
  const failed = upload === "failed"
  return (
    <View
      testID="composer-file"
      style={[styles.chip, { borderColor: failed ? theme.danger : theme.border, backgroundColor: theme.card }]}
    >
      {upload === "uploading" ? (
        <Spinner size={18} color={theme.textMuted} />
      ) : (
        <Icon name={entryIcon(name, "file")} size={18} color={theme.textMuted} />
      )}
      <View style={styles.chipText}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.chipName, { color: theme.text }]}>
          {name}
        </Text>
        <Text numberOfLines={1} style={[styles.chipMeta, { color: failed ? theme.danger : theme.textMuted }]}>
          {failed ? copy("mobile_composer_upload_failed") : formatBytes(bytes)}
        </Text>
      </View>
      {failed && (
        <Pressable
          testID="composer-file-retry"
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_composer_retry_file", { name })}
          onPress={onRetry}
          hitSlop={ACTION_SLOP}
          style={dimOnPress(styles.action)}
        >
          <Icon name="Refresh" size={16} color={theme.text} />
        </Pressable>
      )}
      <Pressable
        testID="composer-file-remove"
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_composer_remove_image", { name })}
        onPress={onRemove}
        hitSlop={{ ...ACTION_SLOP, right: HIT - ACTION }}
        style={dimOnPress(styles.action)}
      >
        <Icon name="Close" size={16} color={theme.textMuted} />
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  files: { gap: 8, paddingHorizontal: 6, paddingTop: 6 },
  imageFrame: { width: TILE, height: TILE, borderRadius: radius.md, overflow: "hidden" },
  image: { width: "100%", height: "100%" },
  imageOutline: { ...StyleSheet.absoluteFill, borderRadius: radius.md, borderWidth: 1, pointerEvents: "none" },
  imageStatus: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  badge: { width: 28, height: 28, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  removeImage: { position: "absolute", top: -6, right: -6 },
  chip: {
    minHeight: TILE,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingStart: 12,
    paddingEnd: 4,
    paddingVertical: 6,
  },
  chipText: { maxWidth: 168, gap: 2 },
  chipName: { fontSize: 14, fontWeight: "500" },
  chipMeta: { fontSize: 12 },
  action: { width: ACTION, height: ACTION, alignItems: "center", justifyContent: "center" },
})
