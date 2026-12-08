import { Image, Modal, Pressable, StyleSheet } from "react-native"
import { copy } from "@/lib/copy"

export function ImageLightbox({ uri, onClose }: { uri: string | null; onClose: () => void }) {
  if (uri === null) return null
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_image_close")}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        onPress={onClose}
        style={styles.backdrop}
      >
        <Image source={{ uri }} resizeMode="contain" accessibilityIgnoresInvertColors style={styles.fill} />
      </Pressable>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.92)", padding: 16 },
  fill: { width: "100%", height: "100%" },
})
