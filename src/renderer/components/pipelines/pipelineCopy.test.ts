import { describe, expect, test } from "vitest"
import { Locale } from "../../../shared/domain.ts"
import {
  encodePipelineActionError,
  PIPELINE_ACTION_ERROR_CODES,
  PIPELINE_FLAG_CODES,
  PIPELINE_RUN_ERROR_CODES,
  PIPELINE_STAGE_SUMMARY_CODES,
  PIPELINE_TEMPLATES,
  type PipelineActionError,
  type PipelineActionErrorCode,
  type PipelineFlag,
  type PipelineFlagCode,
  type PipelineRunError,
  type PipelineRunErrorCode,
  type PipelineStageSummary,
  type PipelineStageSummaryCode,
} from "../../../shared/pipeline.ts"
import { formatErrorTag } from "../../lib/errorMessage.ts"
import {
  formatPipelineFlag,
  formatPipelineRunError,
  formatPipelineStageSummary,
  localizeTemplateStages,
} from "./pipelineCopy.ts"

const sampleFlag = (code: PipelineFlagCode): PipelineFlag => {
  switch (code) {
    case "no_passing_gate_after_changes":
      return { code }
    case "gates_failed":
      return { code, names: ["Lint", "Tests"] }
    case "no_repo_changes":
      return { code }
    case "missing_proof_artifact":
      return { code }
    case "too_many_changed_files":
      return { code, count: 8, limit: 5 }
    case "gate_timed_out":
      return { code, name: "Checks", timeoutSeconds: 60 }
    case "gate_exited":
      return { code, name: "Checks", exitCode: 1 }
    case "capture_exited":
      return { code, exitCode: 2 }
    case "capture_snapshot_failed":
      return { code }
    case "capture_verify_failed":
      return { code }
    case "capture_modified_workspace":
      return { code }
    case "capture_outside_gates":
      return { code }
    case "dirty_submodule":
      return { code, path: "vendor/sub" }
    case "diff_snapshot_failed":
      return { code }
    case "workspace_edited_after_verification":
      return { code }
    case "baseline_snapshot_unavailable":
      return { code }
    case "no_fresh_passing_gate":
      return { code }
    case "no_clean_proof_bundle":
      return { code }
  }
}

const sampleSummary = (code: PipelineStageSummaryCode): PipelineStageSummary => {
  switch (code) {
    case "agent_completed":
      return { code, threadId: "thread-1" }
    case "agent_usage_limit_outside_stage":
      return { code }
    case "agent_interrupted":
      return { code }
    case "agent_stopped":
      return { code }
    case "agent_failed":
      return { code }
    case "agent_incomplete_after_limit":
      return { code }
    case "gate_passed":
      return { code, durationMs: 240 }
    case "gate_timed_out":
      return { code, timeoutSeconds: 30 }
    case "gate_exited":
      return { code, exitCode: 1 }
    case "proof_passed":
      return { code, fileCount: 2, gatesPassed: 1, gatesTotal: 1, artifactCount: 1 }
    case "proof_flagged":
      return { code, flags: [{ code: "no_repo_changes" }] }
    case "proof_failed":
      return { code, flags: [{ code: "missing_proof_artifact" }] }
    case "checkpoint_auto_approved":
      return { code }
    case "checkpoint_prompt":
      return { code, text: "Custom operator prompt" }
  }
}

const sampleRunError = (code: PipelineRunErrorCode): PipelineRunError => {
  switch (code) {
    case "stage_failed":
      return { code, summary: { code: "agent_failed" } }
    case "gate_failed":
      return { code, name: "Lint", summary: { code: "gate_exited", exitCode: 1 } }
    case "cancelled_by_user":
      return { code }
    case "aborted_at_checkpoint":
      return { code }
    case "pipeline_deleted":
      return { code }
    case "worktree_thread_deleted":
      return { code }
    case "worktree_provision_failed":
      return { code }
    case "worktree_unavailable":
      return { code }
    case "worktree_setup_failed":
      return { code }
    case "worktree_not_ready":
      return { code }
    case "tagged_error":
      return { code, tag: "WorktreesChangingError", detail: "Worktrees are changing" }
    case "custom":
      return { code, message: "Operator supplied abort note" }
  }
}

const sampleActionError = (code: PipelineActionErrorCode): PipelineActionError => {
  switch (code) {
    case "pipeline_limit_reached":
      return { code, limit: 100 }
    case "pipeline_name_required":
      return { code }
    case "invalid_stage":
      return { code, issue: { code: "missing_command", name: "Checks" } }
    case "not_awaiting_decision":
      return { code }
    case "revision_note_required":
      return { code }
    case "revision_limit_reached":
      return { code, limit: 10 }
    case "checkpoint_stale":
      return { code }
    case "resume_awaiting_decision":
      return { code }
    case "resume_invalid_status":
      return { code, status: "completed" }
  }
}

describe("pipelineCopy translations", () => {
  test("translates every PipelineFlag code in all four locales", () => {
    for (const code of PIPELINE_FLAG_CODES) {
      const flag = sampleFlag(code)
      const english = formatPipelineFlag(flag, "en")
      expect(english.trim().length).toBeGreaterThan(0)
      for (const locale of Locale.literals) {
        const text = formatPipelineFlag(flag, locale)
        expect(text.trim().length).toBeGreaterThan(0)
        if (locale !== "en") expect(text).not.toBe(english)
      }
    }
  })

  test("translates every PipelineStageSummary code in all four locales", () => {
    for (const code of PIPELINE_STAGE_SUMMARY_CODES) {
      const summary = sampleSummary(code)
      const english = formatPipelineStageSummary(summary, "en")
      expect(english.trim().length).toBeGreaterThan(0)
      for (const locale of Locale.literals) {
        const text = formatPipelineStageSummary(summary, locale)
        expect(text.trim().length).toBeGreaterThan(0)
        if (locale !== "en" && code !== "checkpoint_prompt") {
          expect(text).not.toBe(english)
        }
      }
    }
  })

  test("translates every PipelineRunError code in all four locales", () => {
    for (const code of PIPELINE_RUN_ERROR_CODES) {
      const error = sampleRunError(code)
      const english = formatPipelineRunError(error, "en")
      expect(english.trim().length).toBeGreaterThan(0)
      for (const locale of Locale.literals) {
        const text = formatPipelineRunError(error, locale)
        expect(text.trim().length).toBeGreaterThan(0)
        if (locale !== "en" && code !== "custom") {
          expect(text).not.toBe(english)
        }
      }
    }
  })

  test("translates every domain error tag a pipeline run can surface in all four locales", () => {
    const tags = [
      "WorktreesChangingError",
      "WorktreeUnreachableError",
      "CommandError",
      "GitCommandError",
      "NotFoundError",
      "PersistenceError",
      "AgentError",
    ] as const
    for (const tag of tags) {
      const error: PipelineRunError = { code: "tagged_error", tag, detail: "detail" }
      const english = formatPipelineRunError(error, "en")
      expect(english.trim().length).toBeGreaterThan(0)
      for (const locale of Locale.literals) {
        const text = formatPipelineRunError(error, locale)
        expect(text.trim().length).toBeGreaterThan(0)
        if (locale !== "en") expect(text).not.toBe(english)
      }
    }
  })

  test("translates every PipelineActionError code over RPC in all four locales", () => {
    const _allActionCodesCovered: Exclude<PipelineActionError["code"], PipelineActionErrorCode> extends never
      ? true
      : never = true
    expect(_allActionCodesCovered).toBe(true)
    for (const code of PIPELINE_ACTION_ERROR_CODES) {
      const encoded = encodePipelineActionError(sampleActionError(code))
      const english = formatErrorTag("PipelineError", encoded, "en")
      expect(english.trim().length).toBeGreaterThan(0)
      expect(english).not.toBe(encoded)
      for (const locale of Locale.literals) {
        const text = formatErrorTag("PipelineError", encoded, locale)
        expect(text.trim().length).toBeGreaterThan(0)
        expect(text).not.toBe(encoded)
        if (locale !== "en") expect(text).not.toBe(english)
      }
    }

    const stageIssues = [
      { code: "empty" },
      { code: "too_many", max: 12 },
      { code: "missing_id" },
      { code: "duplicate_id", id: "gate-1" },
      { code: "missing_name" },
      { code: "missing_objective", name: "Implement" },
      { code: "missing_command", name: "Checks" },
      { code: "invalid_timeout", name: "Checks" },
      { code: "invalid_max_files", name: "Proof" },
      { code: "missing_prompt", name: "Sign-off" },
    ] as const
    for (const issue of stageIssues) {
      const encoded = encodePipelineActionError({ code: "invalid_stage", issue })
      const english = formatErrorTag("PipelineError", encoded, "en")
      expect(english.trim().length).toBeGreaterThan(0)
      expect(english).not.toBe(encoded)
      for (const locale of Locale.literals) {
        const text = formatErrorTag("PipelineError", encoded, locale)
        expect(text.trim().length).toBeGreaterThan(0)
        expect(text).not.toBe(encoded)
        if (locale !== "en") expect(text).not.toBe(english)
      }
    }
  })

  test("translates every built-in template stage name, objective, and prompt in all four locales", () => {
    for (const template of PIPELINE_TEMPLATES) {
      const englishStages = localizeTemplateStages(template, "en")
      for (const locale of Locale.literals) {
        const localized = localizeTemplateStages(template, locale)
        expect(localized).toHaveLength(template.stages.length)
        for (let index = 0; index < localized.length; index += 1) {
          const stage = localized[index]!
          const enStage = englishStages[index]!
          expect(stage.name.trim().length).toBeGreaterThan(0)
          if (locale !== "en") expect(stage.name).not.toBe(enStage.name)
          if (stage.kind === "agent" && enStage.kind === "agent") {
            expect(stage.objective.trim().length).toBeGreaterThan(0)
            if (locale !== "en") {
              expect(stage.objective).not.toBe(enStage.objective)
              expect(stage.doNot).not.toBe(enStage.doNot)
              expect(stage.verifyHint).not.toBe(enStage.verifyHint)
            }
          }
          if (stage.kind === "checkpoint" && enStage.kind === "checkpoint") {
            expect(stage.prompt.trim().length).toBeGreaterThan(0)
            if (locale !== "en") expect(stage.prompt).not.toBe(enStage.prompt)
          }
        }
      }
    }
  })
})
