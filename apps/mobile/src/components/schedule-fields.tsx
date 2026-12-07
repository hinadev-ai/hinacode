import { isCronExpression, type RoutineSchedule } from "@shared/domain.ts"
import {
  formatClock,
  nextRuns,
  type Repeat,
  type ScheduleDraft,
  toCron,
  weekdayName,
  weekdays,
} from "@shared/routineSchedule.ts"
import { startTransition, useState } from "react"
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import { SettingsGroup, SettingsRow } from "@/components/settings-rows"
import { Section, Sheet } from "@/components/sheet"
import { HIT, mono, radius } from "@/constants/theme"
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import { copy, locale } from "@/lib/copy"
import { formatRunTime } from "@/lib/routines"

const repeatLabel: Record<Repeat, string> = {
  none: copy("routines_repeat_none"),
  hourly: copy("routines_repeat_hourly"),
  daily: copy("routines_repeat_daily"),
  weekdays: copy("routines_repeat_weekdays"),
  weekly: copy("routines_repeat_weekly"),
  custom: copy("routines_repeat_custom"),
}

const presetOrder: readonly Repeat[] = ["hourly", "daily", "weekdays", "weekly", "custom", "none"]

const hours = Array.from({ length: 24 }, (_, hour) => hour)
const MINUTE_STEP = 5
const minuteSteps = Array.from({ length: 60 / MINUTE_STEP }, (_, step) => step * MINUTE_STEP)

const pad = (value: number) => String(value).padStart(2, "0")

const PREVIEW_RUNS = 3

export function ScheduleFields({
  value,
  timezone,
  onChange,
}: {
  value: ScheduleDraft
  timezone: string
  onChange: (value: ScheduleDraft) => void
}) {
  const [pickingTime, setPickingTime] = useState(false)
  const patch = (next: Partial<ScheduleDraft>) => onChange({ ...value, ...next })
  const changeRepeat = (repeat: Repeat) =>
    patch(repeat === "custom" ? { repeat, cron: toCron(value) ?? value.cron } : { repeat })
  const toggleDay = (day: number) =>
    patch({ days: value.days.includes(day) ? value.days.filter((other) => other !== day) : [...value.days, day] })
  const cron = toCron(value)
  const invalid = cron !== null && !isCronExpression(cron, timezone)
  const timed = value.repeat === "daily" || value.repeat === "weekdays" || value.repeat === "weekly"

  return (
    <>
      <SettingsGroup title={copy("routines_repeat_label")}>
        <View role="radiogroup" accessibilityLabel={copy("routines_repeat_label")} style={styles.chips}>
          {presetOrder.map((repeat) => (
            <Chip
              key={repeat}
              label={repeatLabel[repeat]}
              selected={value.repeat === repeat}
              onPress={() => changeRepeat(repeat)}
            />
          ))}
        </View>
        {value.repeat === "hourly" && (
          <SettingsRow
            icon="Clock"
            label={copy("routines_minute_label")}
            value={`:${pad(value.minute)}`}
            monospace
            onPress={() => startTransition(() => setPickingTime(true))}
          />
        )}
        {timed && (
          <SettingsRow
            icon="Clock"
            label={copy("routines_time_label")}
            value={formatClock(value.hour, value.minute, locale)}
            onPress={() => startTransition(() => setPickingTime(true))}
          />
        )}
        {value.repeat === "weekly" && (
          <View role="group" accessibilityLabel={copy("routines_days_label")} style={styles.chips}>
            {weekdays.map((day) => {
              const selected = value.days.includes(day)
              return (
                <Chip
                  key={day}
                  role="checkbox"
                  label={weekdayName(day, locale)}
                  accessibilityLabel={weekdayName(day, locale, "long")}
                  selected={selected}
                  disabled={selected && value.days.length === 1}
                  onPress={() => toggleDay(day)}
                />
              )
            })}
          </View>
        )}
        {value.repeat === "custom" && (
          <CronInput value={value.cron} invalid={invalid} onChange={(next) => patch({ cron: next })} />
        )}
      </SettingsGroup>
      {cron !== null && !invalid && <NextRuns schedule={{ cron, timezone }} />}
      <TimeSheet
        open={pickingTime}
        hourly={value.repeat === "hourly"}
        hour={value.hour}
        minute={value.minute}
        onPick={patch}
        onClose={() => startTransition(() => setPickingTime(false))}
      />
    </>
  )
}

function CronInput({
  value,
  invalid,
  onChange,
}: {
  value: string
  invalid: boolean
  onChange: (value: string) => void
}) {
  const theme = useTheme()
  return (
    <View style={styles.cron}>
      <TextInput
        testID="routine-cron"
        accessibilityLabel={copy("routines_cron_label")}
        aria-invalid={invalid}
        value={value}
        onChangeText={onChange}
        placeholder="0 9 * * 1-5"
        placeholderTextColor={theme.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={[
          styles.cronInput,
          { color: theme.text, backgroundColor: theme.surface, borderColor: invalid ? theme.danger : theme.border },
        ]}
      />
      {invalid && (
        <Text accessibilityRole="alert" style={[styles.invalid, { color: theme.danger }]}>
          {copy("routines_cron_invalid")}
        </Text>
      )}
    </View>
  )
}

function NextRuns({ schedule }: { schedule: RoutineSchedule }) {
  const theme = useTheme()
  const now = useNow(60_000)
  const runs = nextRuns(schedule, new Date(now), PREVIEW_RUNS)
  if (runs.length === 0) return null
  return (
    <SettingsGroup title={copy("routines_next_runs", { timezone: schedule.timezone })}>
      <View style={styles.runs}>
        {runs.map((run) => (
          <Text key={run.getTime()} style={[styles.run, { color: theme.text }]}>
            {formatRunTime(run, schedule.timezone)}
          </Text>
        ))}
      </View>
    </SettingsGroup>
  )
}

function TimeSheet({
  open,
  hourly,
  hour,
  minute,
  onPick,
  onClose,
}: {
  open: boolean
  hourly: boolean
  hour: number
  minute: number
  onPick: (time: { hour?: number; minute?: number }) => void
  onClose: () => void
}) {
  // oxlint-disable-next-line unicorn/no-array-sort -- Hermes has no `toSorted`; the spread made a copy.
  const minutes = [...new Set([...minuteSteps, minute])].sort((a, b) => a - b)
  return (
    <Sheet title={copy(hourly ? "routines_minute_label" : "routines_time_label")} open={open} onClose={onClose} fit>
      {!hourly && (
        <Section title={copy("mobile_routines_hour")}>
          <View style={styles.chips}>
            {hours.map((value) => (
              <Chip key={value} label={pad(value)} monospace selected={value === hour} onPress={() => onPick({ hour: value })} />
            ))}
          </View>
        </Section>
      )}
      <Section title={copy("routines_minute_label")}>
        <View style={styles.chips}>
          {minutes.map((value) => (
            <Chip
              key={value}
              label={`:${pad(value)}`}
              monospace
              selected={value === minute}
              onPress={() => {
                onPick({ minute: value })
                onClose()
              }}
            />
          ))}
        </View>
      </Section>
    </Sheet>
  )
}

function Chip({
  label,
  accessibilityLabel,
  selected,
  role = "radio",
  monospace = false,
  disabled = false,
  onPress,
}: {
  label: string
  accessibilityLabel?: string
  selected: boolean
  role?: "radio" | "checkbox"
  monospace?: boolean
  disabled?: boolean
  onPress: () => void
}) {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? label}
      aria-checked={selected}
      aria-disabled={disabled}
      disabled={disabled}
      hitSlop={(HIT - CHIP_HEIGHT) / 2}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: selected ? theme.text : theme.surface,
          borderColor: selected ? theme.text : theme.border,
        },
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.chipLabel, monospace && styles.mono, { color: selected ? theme.background : theme.text }]}>
        {label}
      </Text>
    </Pressable>
  )
}

const CHIP_HEIGHT = 36

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 },
  chip: {
    minHeight: CHIP_HEIGHT,
    minWidth: CHIP_HEIGHT + 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pressed: { opacity: 0.7 },
  chipLabel: { fontSize: 15, fontWeight: "500" },
  mono: { fontFamily: mono, fontSize: 14, fontVariant: ["tabular-nums"] },
  cron: { gap: 6, padding: 12 },
  cronInput: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    fontFamily: mono,
    fontSize: 14,
  },
  invalid: { fontSize: 13, lineHeight: 18 },
  runs: { gap: 6, padding: 16 },
  run: { fontSize: 15, fontVariant: ["tabular-nums"] },
})
