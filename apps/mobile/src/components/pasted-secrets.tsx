import { SECRET_NAME } from "@shared/mentions.ts"
import { type DetectedSecret, maskSecret } from "@shared/secretDetection.ts"
import { useState } from "react"
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import { Icon } from "@/components/icon"
import { FadeIn } from "@/components/motion"
import { useAction } from "@/components/request-cards"
import { Button } from "@/components/ui"
import { HIT, mono, radius, subheading } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy, copyPlural } from "@/lib/copy"

const nameProblem = (name: string, others: readonly string[]) =>
  !SECRET_NAME.test(name) ? copy("secret_name_invalid") : others.includes(name) ? copy("secret_name_taken") : null

export function PastedSecretsReview({
  secrets,
  saving,
  onSave,
  onKeep,
}: {
  secrets: readonly DetectedSecret[]
  saving: boolean
  onSave: (named: readonly DetectedSecret[]) => Promise<void>
  onKeep: () => void
}) {
  const theme = useTheme()
  const { error, run } = useAction()
  const [names, setNames] = useState<Readonly<Record<string, string>>>({})
  const named = secrets.map((secret) => ({ ...secret, name: names[secret.match] ?? secret.name }))
  const problems = named.map(({ name }, index) =>
    nameProblem(
      name,
      named.slice(0, index).map((other) => other.name),
    ),
  )
  const valid = problems.every((problem) => problem === null)
  const save = () => {
    if (valid && !saving) void run(() => onSave(named))
  }

  return (
    <FadeIn style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
      <View testID="pasted-secrets" style={styles.head}>
        <Icon name="Key" size={16} color={theme.attention} />
        <Text accessibilityRole="header" {...subheading} style={[styles.title, { color: theme.text }]}>
          {copyPlural("secret_paste_title", secrets.length)}
        </Text>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.rows} contentContainerStyle={styles.rowList}>
        {named.map(({ match, value, name }, index) => (
          <View key={match} style={styles.secret}>
            <View style={styles.row}>
              <Text numberOfLines={1} style={[styles.masked, { color: theme.textMuted }]}>
                {maskSecret(value)}
              </Text>
              <TextInput
                accessibilityLabel={copy("secret_paste_name", { masked: maskSecret(value) })}
                aria-invalid={problems[index] !== null}
                value={name}
                onChangeText={(next) => setNames({ ...names, [match]: next })}
                onSubmitEditing={save}
                editable={!saving}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                returnKeyType="done"
                style={[styles.name, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]}
              />
            </View>
            {problems[index] !== null && (
              <Text style={[styles.problem, { color: theme.danger }]}>{problems[index]}</Text>
            )}
          </View>
        ))}
      </ScrollView>
      <View style={styles.actions}>
        <Button
          testID="pasted-secrets-save"
          label={copyPlural("secret_paste_save", secrets.length)}
          variant="primary"
          busy={saving}
          disabled={!valid}
          onPress={save}
          style={styles.save}
        />
        <Button testID="pasted-secrets-keep" label={copy("secret_paste_keep")} disabled={saving} onPress={onKeep} />
      </View>
      {error !== null && (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          numberOfLines={3}
          style={[styles.problem, { color: theme.danger }]}
        >
          {error}
        </Text>
      )}
    </FadeIn>
  )
}

const ROWS_MAX_HEIGHT = 168

const styles = StyleSheet.create({
  card: { padding: 12, gap: 12, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flexShrink: 1, fontSize: 15, fontWeight: "600" },
  rows: { maxHeight: ROWS_MAX_HEIGHT, flexGrow: 0 },
  rowList: { gap: 8 },
  secret: { gap: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  masked: { width: 88, fontFamily: mono, fontSize: 13 },
  name: {
    flex: 1,
    minWidth: 0,
    minHeight: HIT,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    fontFamily: mono,
    fontSize: 14,
  },
  problem: { fontSize: 13, lineHeight: 18 },
  actions: { flexDirection: "row", gap: 8 },
  save: { flex: 1 },
})
