import { codeHostName, codeHostOfUrl, pullRequestNumberLabel } from "@shared/codeHost.ts"
import type { PullRequestDetail, ReviewSubmission, ReviewVerdict } from "@shared/domain.ts"
import { useState } from "react"
import { StyleSheet, TextInput, View } from "react-native"
import { Sheet } from "@/components/sheet"
import { Button, Notice } from "@/components/ui"
import { HIT, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { call } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"

type Submit = "comment" | ReviewVerdict

const send = (detail: PullRequestDetail, kind: Submit, body: string) => {
  if (kind === "comment") return call("github.comment", { url: detail.url, body })
  const review: ReviewSubmission =
    kind === "approve" ? { verdict: "approve", body } : { verdict: "requestChanges", body }
  return call("github.review", { url: detail.url, review, head: detail.head })
}

export function ReviewSheet({
  detail,
  open,
  onClose,
  onChanged,
}: {
  detail: PullRequestDetail
  open: boolean
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const theme = useTheme()
  const host = codeHostOfUrl(detail.url)
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState<Submit | null>(null)
  const [error, setError] = useState<string | null>(null)
  const empty = body.trim() === ""

  const submit = async (kind: Submit) => {
    setBusy(kind)
    setError(null)
    try {
      await send(detail, kind, body)
      setBody("")
      onClose()
      await onChanged()
    } catch (cause) {
      setError(errorText(cause))
    }
    setBusy(null)
  }

  return (
    <Sheet
      title={copy("mobile_pr_review_sheet_title", { number: pullRequestNumberLabel(host, detail.number) })}
      open={open}
      onClose={onClose}
      fit
    >
      <View style={styles.form}>
        <TextInput
          testID="pull-request-review-body"
          accessibilityLabel={copy("mobile_pr_comment_placeholder", { host: codeHostName(host) })}
          placeholder={copy("mobile_pr_comment_placeholder", { host: codeHostName(host) })}
          placeholderTextColor={theme.textMuted}
          value={body}
          onChangeText={setBody}
          multiline
          textAlignVertical="top"
          style={[styles.input, { color: theme.text, backgroundColor: theme.card, borderColor: theme.border }]}
        />
        {error !== null && <Notice tone="danger" text={error} />}
        <Button
          testID="pull-request-review-approve"
          label={copy("mobile_pr_review_approve")}
          icon="CheckCircle"
          variant="primary"
          busy={busy === "approve"}
          disabled={busy !== null}
          onPress={() => void submit("approve")}
          style={styles.button}
        />
        <View style={styles.row}>
          <Button
            testID="pull-request-review-comment"
            label={copy("mobile_pr_comment_submit")}
            icon="Chat"
            busy={busy === "comment"}
            disabled={busy !== null || empty}
            onPress={() => void submit("comment")}
            style={[styles.button, styles.grow]}
          />
          <Button
            testID="pull-request-review-request-changes"
            label={copy("mobile_pr_review_request_changes")}
            icon="Warning"
            variant="danger"
            busy={busy === "requestChanges"}
            disabled={busy !== null || empty}
            onPress={() => void submit("requestChanges")}
            style={[styles.button, styles.grow]}
          />
        </View>
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  form: { gap: 12, paddingHorizontal: 16, paddingBottom: 8 },
  input: {
    minHeight: 120,
    maxHeight: 240,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 16,
  },
  row: { flexDirection: "row", gap: 10 },
  button: { minHeight: HIT + 4, borderRadius: radius.full },
  grow: { flex: 1 },
})
