import { useAtomValue } from "@effect/atom-react"
import type { Attachment } from "@shared/domain.ts"
import { Atom } from "effect/reactivity"
import { router } from "expo-router"
import { type ReactNode, startTransition, useState } from "react"
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { ImageLightbox } from "@/components/image-lightbox"
import { radius } from "@/constants/theme"
import { useThreadServer } from "@/hooks/use-server"
import { useScheme, useTheme } from "@/hooks/use-theme"
import { copy, locale } from "@/lib/copy"
import { dimOnPress } from "@/lib/dim-on-press"
import { entryIcon, fileKind } from "@/lib/file-kinds"
import { asLoaded, familyOf, rpcFamily } from "@/lib/remote"

const SINGLE_THUMB = 168
const COMPACT_THUMB = 108

const attachmentRead = rpcFamily("attachments.read")
const attachmentImage = familyOf((path: string, server: string | null) =>
  attachmentRead({ path }, server).pipe(Atom.setIdleTTL("5 minutes")),
)

const formatUnit = (value: number, unit: string, unitDisplay: "short" | "long" = "short") =>
  new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay }).format(Math.round(value * 10) / 10)

export function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return formatUnit(bytes / 1024 ** 3, "gigabyte")
  if (bytes >= 1024 ** 2) return formatUnit(bytes / 1024 ** 2, "megabyte")
  if (bytes >= 1024) return formatUnit(bytes / 1024, "kilobyte")
  return formatUnit(bytes, "byte", "long")
}

export function AttachmentView({
  attachment,
  threadId,
  compact = false,
  onLongPress,
}: {
  attachment: Attachment
  threadId: string
  compact?: boolean
  onLongPress?: () => void
}) {
  const { id, name, path, mime, bytes, kind } = attachment
  const chip = (
    <Pressable
      testID="attachment-file"
      accessibilityRole="button"
      accessibilityLabel={`${copy("mobile_chat_open_image", { name })}, ${formatBytes(bytes)}`}
      onPress={() =>
        router.push({
          pathname: "/thread/[id]/attachment",
          params: { id: threadId, attachment: id, path, name, mime, bytes: String(bytes) },
        })
      }
      onLongPress={onLongPress}
      style={dimOnPress(styles.chipButton)}
    >
      <FileChip attachment={attachment} />
    </Pressable>
  )
  if (kind !== "image" || fileKind(name, mime) !== "image") return chip
  return (
    <ImageAttachment
      attachment={attachment}
      threadId={threadId}
      compact={compact}
      onLongPress={onLongPress}
      unreadable={chip}
    />
  )
}

function ImageAttachment({
  attachment,
  threadId,
  compact,
  onLongPress,
  unreadable,
}: {
  attachment: Attachment
  threadId: string
  compact: boolean
  onLongPress: (() => void) | undefined
  unreadable: ReactNode
}) {
  const theme = useTheme()
  const scheme = useScheme()
  const server = useThreadServer(threadId)
  const loaded = asLoaded(useAtomValue(attachmentImage(attachment.path, server?.id ?? null)))
  const [brokenPath, setBrokenPath] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const broken = brokenPath === attachment.path
  const size = compact ? COMPACT_THUMB : SINGLE_THUMB
  const borderRadius = compact ? radius.md : radius.lg
  const imageOutline = scheme === "dark" ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)"

  if (loaded === null) {
    return (
      <View
        accessible
        accessibilityLabel={attachment.name}
        style={[
          styles.placeholder,
          { width: size, height: size, borderRadius, borderColor: theme.border, backgroundColor: theme.surfaceStrong },
        ]}
      >
        <ActivityIndicator size="small" color={theme.textMuted} />
      </View>
    )
  }

  if ("error" in loaded) return <FileChip attachment={attachment} gone />
  if (broken) return unreadable

  const { dataUrl } = loaded.value
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_chat_open_image", { name: attachment.name })}
        onPress={() => startTransition(() => setOpen(true))}
        onLongPress={onLongPress}
        style={[
          styles.thumbFrame,
          { width: size, height: size, borderRadius, backgroundColor: theme.surfaceStrong },
        ]}
      >
        <Image
          source={{ uri: dataUrl }}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
          onError={() => setBrokenPath(attachment.path)}
          style={styles.thumb}
        />
        <View pointerEvents="none" style={[styles.imageOutline, { borderRadius, borderColor: imageOutline }]} />
      </Pressable>
      <ImageLightbox uri={open ? dataUrl : null} onClose={() => startTransition(() => setOpen(false))} />
    </>
  )
}

function FileChip({ attachment, gone = false }: { attachment: Attachment; gone?: boolean }) {
  const theme = useTheme()
  return (
    <View
      style={[
        styles.chip,
        {
          borderColor: theme.border,
          backgroundColor: gone ? "transparent" : theme.card,
          borderStyle: gone ? "dashed" : "solid",
        },
      ]}
    >
      <Icon name={entryIcon(attachment.name, "file")} size={18} color={theme.textMuted} />
      <View style={styles.chipText}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.chipName, { color: gone ? theme.textMuted : theme.text }]}>
          {attachment.name}
        </Text>
        <Text numberOfLines={1} style={[styles.chipMeta, { color: theme.textMuted }]}>
          {gone ? copy("mobile_chat_attachment_gone") : formatBytes(attachment.bytes)}
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  placeholder: {
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  thumbFrame: {
    overflow: "hidden",
  },
  imageOutline: {
    ...StyleSheet.absoluteFill,
    borderWidth: 1,
  },
  thumb: { width: "100%", height: "100%" },
  chipButton: { alignSelf: "flex-start", maxWidth: "100%", borderRadius: radius.md },
  chip: {
    maxWidth: 224,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  chipText: { flexShrink: 1, gap: 2 },
  chipName: { fontSize: 13, fontWeight: "500" },
  chipMeta: { fontSize: 11 },
})
