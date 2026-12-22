import { Image, Modal, Pressable, StyleSheet, useWindowDimensions } from "react-native"
import { GestureDetector, GestureHandlerRootView, usePanGesture } from "react-native-gesture-handler"
import Animated, {
  cancelAnimation,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"
import { cssEase, duration, project } from "@/constants/motion"
import { copy } from "@/lib/copy"
import { impactLight } from "@/lib/haptics"

const DISMISS_SHARE = 0.25

const imageEnter = {
  from: { opacity: 0, transform: [{ scale: 0.95 }] },
  to: { opacity: 1, transform: [{ scale: 1 }] },
}

export function ImageLightbox({ uri, onClose }: { uri: string | null; onClose: () => void }) {
  if (uri === null) return null
  return (
    <Modal visible transparent statusBarTranslucent animationType="fade" onRequestClose={onClose}>
      <GestureHandlerRootView style={styles.root}>
        <LightboxBody uri={uri} onClose={onClose} />
      </GestureHandlerRootView>
    </Modal>
  )
}

function LightboxBody({ uri, onClose }: { uri: string; onClose: () => void }) {
  const { height } = useWindowDimensions()
  const reduced = useReducedMotion()
  const dragY = useSharedValue(0)
  const startY = useSharedValue(0)

  const drag = usePanGesture({
    activeOffsetY: [-10, 10],
    onActivate: () => {
      "worklet"
      cancelAnimation(dragY)
      startY.set(dragY.get())
    },
    onUpdate: (event) => {
      "worklet"
      dragY.set(startY.get() + event.translationY)
    },
    onDeactivate: (event) => {
      "worklet"
      const projected = dragY.get() + project(event.velocityY)
      if (!event.canceled && Math.abs(projected) > height * DISMISS_SHARE) {
        if (reduced) {
          scheduleOnRN(onClose)
          return
        }
        const target = projected >= 0 ? height : -height
        dragY.set(
          withSpring(
            target,
            { duration: duration.sheet, dampingRatio: 1, velocity: event.velocityY, overshootClamping: true },
            (finished) => {
              if (finished) scheduleOnRN(onClose)
            },
          ),
        )
      } else {
        if (dragY.get() !== 0) scheduleOnRN(impactLight)
        dragY.set(reduced ? 0 : withSpring(0, { duration: duration.sheet, dampingRatio: 0.8, velocity: event.velocityY }))
      }
    },
  })

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(Math.abs(dragY.get()), [0, height * 0.5], [1, 0], Extrapolation.CLAMP),
  }))

  const imageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: dragY.get() },
      { scale: interpolate(Math.abs(dragY.get()), [0, height * 0.5], [1, 0.9], Extrapolation.CLAMP) },
    ],
  }))

  return (
    <GestureDetector gesture={drag}>
      <Animated.View style={styles.root}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim, backdropStyle]} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_image_close")}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          onPress={onClose}
          style={styles.stage}
        >
          <Animated.View style={[styles.fill, imageStyle]}>
            <Animated.View
              style={[
                styles.fill,
                !reduced && {
                  animationName: imageEnter,
                  animationDuration: duration.base,
                  animationTimingFunction: cssEase.out,
                },
              ]}
            >
              <Image source={{ uri }} resizeMode="contain" accessibilityIgnoresInvertColors style={styles.fill} />
            </Animated.View>
          </Animated.View>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scrim: { backgroundColor: "rgba(0, 0, 0, 0.92)" },
  stage: { flex: 1, padding: 16 },
  fill: { width: "100%", height: "100%" },
})
