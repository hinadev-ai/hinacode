import { StyleSheet, Text, TextInput, type TextInputProps, View } from "react-native"
import { mono, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"

export function TextField({
  id,
  label,
  optional = false,
  monospace = false,
  hint,
  ...input
}: TextInputProps & { id: string; label: string; optional?: boolean; monospace?: boolean; hint?: string }) {
  const theme = useTheme()
  return (
    <View style={styles.field}>
      <Text nativeID={`${id}-label`} style={[styles.label, { color: theme.text }]}>
        {label}
        {optional && (
          <Text style={[styles.optional, { color: theme.textMuted }]}> {copy("mobile_project_optional")}</Text>
        )}
      </Text>
      <TextInput
        testID={id}
        accessibilityLabel={label}
        accessibilityLabelledBy={`${id}-label`}
        accessibilityHint={hint}
        placeholderTextColor={theme.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={[
          styles.input,
          monospace && styles.mono,
          input.multiline === true && styles.multiline,
          { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border },
        ]}
        {...input}
      />
      {hint !== undefined && <Text style={[styles.hint, { color: theme.textMuted }]}>{hint}</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  field: { gap: 8 },
  label: { fontSize: 14, fontWeight: "600" },
  optional: { fontWeight: "400" },
  input: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    fontSize: 16,
  },
  mono: { fontFamily: mono, fontSize: 14 },
  multiline: { minHeight: 140, maxHeight: 280, paddingVertical: 12, lineHeight: 22, textAlignVertical: "top" },
  hint: { fontSize: 13, lineHeight: 18 },
})
