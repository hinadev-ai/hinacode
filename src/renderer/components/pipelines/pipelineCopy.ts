import type { Locale } from "../../../shared/domain.ts"
import type {
  PipelineFlag,
  PipelineRunError,
  PipelineStage,
  PipelineStageSummary,
  PipelineTemplate,
} from "../../../shared/pipeline.ts"
import { formatErrorTag } from "../../lib/errorMessage.ts"
import { m } from "../../paraglide/messages.js"

type MessageOptions = { readonly locale: Locale } | undefined

const optionsOf = (locale: Locale | undefined): MessageOptions => (locale === undefined ? undefined : { locale })

export const formatPipelineFlag = (flag: PipelineFlag, locale?: Locale): string => {
  const options = optionsOf(locale)
  switch (flag.code) {
    case "no_passing_gate_after_changes":
      return m.pipelines_flag_no_passing_gate_after_changes({}, options)
    case "gates_failed":
      return m.pipelines_flag_gates_failed({ names: flag.names.join(m.pipelines_list_separator({}, options)) }, options)
    case "no_repo_changes":
      return m.pipelines_flag_no_repo_changes({}, options)
    case "missing_proof_artifact":
      return m.pipelines_flag_missing_proof_artifact({}, options)
    case "too_many_changed_files":
      return m.pipelines_flag_too_many_changed_files({ count: flag.count, limit: String(flag.limit) }, options)
    case "gate_timed_out":
      return m.pipelines_flag_gate_timed_out({ name: flag.name, timeoutSeconds: String(flag.timeoutSeconds) }, options)
    case "gate_exited":
      return m.pipelines_flag_gate_exited({ name: flag.name, exitCode: String(flag.exitCode) }, options)
    case "capture_exited":
      return m.pipelines_flag_capture_exited({ exitCode: String(flag.exitCode) }, options)
    case "capture_snapshot_failed":
      return m.pipelines_flag_capture_snapshot_failed({}, options)
    case "capture_verify_failed":
      return m.pipelines_flag_capture_verify_failed({}, options)
    case "capture_modified_workspace":
      return m.pipelines_flag_capture_modified_workspace({}, options)
    case "capture_outside_gates":
      return m.pipelines_flag_capture_outside_gates({}, options)
    case "dirty_submodule":
      return m.pipelines_flag_dirty_submodule({ path: flag.path }, options)
    case "diff_snapshot_failed":
      return m.pipelines_flag_diff_snapshot_failed({}, options)
    case "workspace_edited_after_verification":
      return m.pipelines_flag_workspace_edited_after_verification({}, options)
    case "baseline_snapshot_unavailable":
      return m.pipelines_flag_baseline_snapshot_unavailable({}, options)
    case "no_fresh_passing_gate":
      return m.pipelines_flag_no_fresh_passing_gate({}, options)
    case "no_clean_proof_bundle":
      return m.pipelines_flag_no_clean_proof_bundle({}, options)
  }
}

export const formatPipelineStageSummary = (summary: PipelineStageSummary, locale?: Locale): string => {
  const options = optionsOf(locale)
  switch (summary.code) {
    case "agent_completed":
      return m.pipelines_summary_agent_completed({ threadId: summary.threadId }, options)
    case "agent_usage_limit_outside_stage":
      return m.pipelines_summary_agent_usage_limit_outside_stage({}, options)
    case "agent_interrupted":
      return m.pipelines_summary_agent_interrupted({}, options)
    case "agent_stopped":
      return m.pipelines_summary_agent_stopped({}, options)
    case "agent_failed":
      return m.pipelines_summary_agent_failed({}, options)
    case "agent_incomplete_after_limit":
      return m.pipelines_summary_agent_incomplete_after_limit({}, options)
    case "gate_passed":
      return m.pipelines_summary_gate_passed({ durationMs: String(summary.durationMs) }, options)
    case "gate_timed_out":
      return m.pipelines_summary_gate_timed_out({ timeoutSeconds: String(summary.timeoutSeconds) }, options)
    case "gate_exited":
      return m.pipelines_summary_gate_exited({ exitCode: String(summary.exitCode) }, options)
    case "proof_passed": {
      const diff =
        summary.fileCount === 0
          ? m.pipelines_proof_diff_empty({}, options)
          : m.pipelines_proof_diff({ files: summary.fileCount }, options)
      const gates = m.pipelines_proof_gates(
        { passed: String(summary.gatesPassed), total: String(summary.gatesTotal) },
        options,
      )
      const artifacts = m.pipelines_proof_artifacts({ count: summary.artifactCount }, options)
      return m.pipelines_summary_proof_passed({ diff, gates, artifacts }, options)
    }
    case "proof_flagged":
      return summary.flags
        .map((flag) => formatPipelineFlag(flag, locale))
        .join(m.pipelines_summary_list_separator({}, options))
    case "proof_failed":
      return m.pipelines_summary_proof_failed(
        {
          reasons: summary.flags
            .map((flag) => formatPipelineFlag(flag, locale))
            .join(m.pipelines_summary_list_separator({}, options)),
        },
        options,
      )
    case "checkpoint_auto_approved":
      return m.pipelines_summary_checkpoint_auto_approved({}, options)
    case "checkpoint_prompt":
      return summary.text
  }
}

export const formatPipelineRunError = (error: PipelineRunError, locale?: Locale): string => {
  const options = optionsOf(locale)
  switch (error.code) {
    case "stage_failed":
      return formatPipelineStageSummary(error.summary, locale)
    case "gate_failed":
      return m.pipelines_error_gate_failed(
        { name: error.name, reason: formatPipelineStageSummary(error.summary, locale) },
        options,
      )
    case "cancelled_by_user":
      return m.pipelines_error_cancelled_by_user({}, options)
    case "aborted_at_checkpoint":
      return m.pipelines_error_aborted_at_checkpoint({}, options)
    case "pipeline_deleted":
      return m.pipelines_error_pipeline_deleted({}, options)
    case "worktree_thread_deleted":
      return m.pipelines_error_worktree_thread_deleted({}, options)
    case "worktree_provision_failed":
      return m.pipelines_error_worktree_provision_failed({}, options)
    case "worktree_unavailable":
      return m.pipelines_error_worktree_unavailable({}, options)
    case "worktree_setup_failed":
      return m.pipelines_error_worktree_setup_failed({}, options)
    case "worktree_not_ready":
      return m.pipelines_error_worktree_not_ready({}, options)
    case "tagged_error":
      return formatErrorTag(error.tag, error.detail, locale)
    case "custom":
      return error.message
  }
}

export const localizeTemplateStages = (template: PipelineTemplate, locale?: Locale): ReadonlyArray<PipelineStage> => {
  const options = optionsOf(locale)
  return template.stages.map((stage): PipelineStage => {
    const key = `${template.id}:${stage.id}`
    switch (key) {
      case "bugfix-proof:implement":
        return stage.kind === "agent"
          ? {
              ...stage,
              name: m.pipelines_template_bugfix_stage_implement_name({}, options),
              objective: m.pipelines_template_bugfix_stage_implement_objective({}, options),
              doNot: m.pipelines_template_bugfix_stage_implement_donot({}, options),
              verifyHint: m.pipelines_template_bugfix_stage_implement_verify({}, options),
            }
          : stage
      case "bugfix-proof:verify-gate":
        return { ...stage, name: m.pipelines_template_bugfix_stage_gate_name({}, options) }
      case "bugfix-proof:proof-bundle":
        return { ...stage, name: m.pipelines_template_bugfix_stage_proof_name({}, options) }
      case "bugfix-proof:decision":
        return stage.kind === "checkpoint"
          ? {
              ...stage,
              name: m.pipelines_template_bugfix_stage_decision_name({}, options),
              prompt: m.pipelines_template_bugfix_stage_decision_prompt({}, options),
            }
          : stage
      case "pr-hardening:harden":
        return stage.kind === "agent"
          ? {
              ...stage,
              name: m.pipelines_template_hardening_stage_harden_name({}, options),
              objective: m.pipelines_template_hardening_stage_harden_objective({}, options),
              doNot: m.pipelines_template_hardening_stage_harden_donot({}, options),
              verifyHint: m.pipelines_template_hardening_stage_harden_verify({}, options),
            }
          : stage
      case "pr-hardening:ci-gate":
        return { ...stage, name: m.pipelines_template_hardening_stage_gate_name({}, options) }
      case "pr-hardening:proof":
        return { ...stage, name: m.pipelines_template_hardening_stage_proof_name({}, options) }
      case "pr-hardening:release-checkpoint":
        return stage.kind === "checkpoint"
          ? {
              ...stage,
              name: m.pipelines_template_hardening_stage_checkpoint_name({}, options),
              prompt: m.pipelines_template_hardening_stage_checkpoint_prompt({}, options),
            }
          : stage
      case "audited-refactor:refactor":
        return stage.kind === "agent"
          ? {
              ...stage,
              name: m.pipelines_template_refactor_stage_refactor_name({}, options),
              objective: m.pipelines_template_refactor_stage_refactor_objective({}, options),
              doNot: m.pipelines_template_refactor_stage_refactor_donot({}, options),
              verifyHint: m.pipelines_template_refactor_stage_refactor_verify({}, options),
            }
          : stage
      case "audited-refactor:test-gate":
        return { ...stage, name: m.pipelines_template_refactor_stage_gate_name({}, options) }
      case "audited-refactor:diff-proof":
        return { ...stage, name: m.pipelines_template_refactor_stage_proof_name({}, options) }
      case "audited-refactor:review-checkpoint":
        return stage.kind === "checkpoint"
          ? {
              ...stage,
              name: m.pipelines_template_refactor_stage_checkpoint_name({}, options),
              prompt: m.pipelines_template_refactor_stage_checkpoint_prompt({}, options),
            }
          : stage
      default:
        return stage
    }
  })
}
