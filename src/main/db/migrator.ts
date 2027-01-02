import { Effect } from "effect"
import { Migrator } from "effect/sql"
import init from "./migrations/0001_init.ts"
import automations from "./migrations/0002_automations.ts"
import threadEffort from "./migrations/0004_thread_effort.ts"
import threadAccessMode from "./migrations/0005_thread_access_mode.ts"
import messagesFts from "./migrations/0008_messages_fts.ts"
import turnBaseTree from "./migrations/0007_turn_base_tree.ts"
import threadLimited from "./migrations/0006_thread_limited.ts"
import archive from "./migrations/0009_archive.ts"
import agentAccounts from "./migrations/0010_agent_accounts.ts"
import museProvider from "./migrations/0011_muse_provider.ts"
import accountHome from "./migrations/0012_account_home.ts"
import pullRequestWatch from "./migrations/0013_pull_request_watch.ts"
import threadPin from "./migrations/0014_thread_pin.ts"
import environments from "./migrations/0015_environments.ts"
import threadQueue from "./migrations/0016_thread_queue.ts"
import ftsOnCompletion from "./migrations/0017_fts_on_completion.ts"
import threadUserSkills from "./migrations/0018_thread_user_skills.ts"
import projectLinearReview from "./migrations/0019_project_linear_review.ts"
import pullRequestGuide from "./migrations/0020_pull_request_guide.ts"
import projectKind from "./migrations/0021_project_kind.ts"
import environmentRelay from "./migrations/0022_environment_relay.ts"
import environmentSource from "./migrations/0023_environment_source.ts"
import threadSnooze from "./migrations/0025_thread_snooze.ts"
import fork from "./migrations/0026_fork.ts"
import settingsFiles from "./migrations/0027_settings_files.ts"
import threadDevice from "./migrations/0028_thread_device.ts"
import listenersPickInterface from "./migrations/0029_listeners_pick_interface.ts"
import sideChat from "./migrations/0030_side_chat.ts"
import projectActions from "./migrations/0032_project_actions.ts"
import messageOpen from "./migrations/0031_message_open.ts"
import threadDraft from "./migrations/0033_thread_draft.ts"
import opencodeProvider from "./migrations/0035_opencode_provider.ts"
import archiveSharedChats from "./migrations/0024_archive_shared_chats.ts"
import ftsToolTitles from "./migrations/0034_fts_tool_titles.ts"
import threadScheduled from "./migrations/0036_thread_scheduled.ts"
import ftsCjkGrams from "./migrations/0037_fts_cjk_grams.ts"
import messagePart from "./migrations/0038_message_part.ts"
import threadParent from "./migrations/0039_thread_parent.ts"
import remotePrivateNetworks from "./migrations/0040_remote_private_networks.ts"
import threadWorkStarted from "./migrations/0041_thread_work_started.ts"
import threadSettled from "./migrations/0042_thread_settled.ts"
import pullRequestObservedStatus from "./migrations/0043_pull_request_observed_status.ts"
import dropThreadUserSkills from "./migrations/0044_drop_thread_user_skills.ts"
import magpieProvider from "./migrations/0045_magpie_provider.ts"
import appConnection from "./migrations/0046_app_connection.ts"
import routines from "./migrations/0047_routines.ts"
import dropPullRequestObservedStatus from "./migrations/0048_drop_pull_request_observed_status.ts"
import threadDeviceGuest from "./migrations/0049_thread_device_guest.ts"
import threadDeviceClient from "./migrations/0050_thread_device_client.ts"
import turnEndTree from "./migrations/0051_turn_end_tree.ts"
import piProvider from "./migrations/0052_pi_provider.ts"
import threadInterrupted from "./migrations/0053_thread_interrupted.ts"
import remoteDevice from "./migrations/0054_remote_device.ts"
import environmentHostKey from "./migrations/0055_environment_host_key.ts"
import remoteDeviceSource from "./migrations/0056_remote_device_source.ts"
import antigravityProvider from "./migrations/0057_antigravity_provider.ts"
import botProjectKind from "./migrations/0058_bot_project_kind.ts"
import botItem from "./migrations/0059_bot_item.ts"
import worktreeArchivedHead from "./migrations/0060_worktree_archived_head.ts"
import sakanaProvider from "./migrations/0061_sakana_provider.ts"
import turnCheckpoints from "./migrations/0062_turn_checkpoints.ts"
import threadRace from "./migrations/0063_thread_race.ts"
import sandboxMachine from "./migrations/0064_sandbox_machine.ts"
import threadTurnEndedAt from "./migrations/0065_thread_turn_ended_at.ts"
import botConnector from "./migrations/0066_bot_connector.ts"
import botItemConductor from "./migrations/0067_bot_item_conductor.ts"
import botItemRemoteTarget from "./migrations/0068_bot_item_remote_target.ts"
import sandboxPhase from "./migrations/0069_sandbox_phase.ts"
import grokProvider from "./migrations/0070_grok_provider.ts"
import projectFolder from "./migrations/0071_project_folder.ts"
import projectCoordination from "./migrations/0072_project_coordination.ts"
import worktreeExternal from "./migrations/0073_worktree_external.ts"
import projectIcon from "./migrations/0074_project_icon.ts"
import projectPeerMessages from "./migrations/0077_project_peer_messages.ts"
import threadLastStop from "./migrations/0075_thread_last_stop.ts"
import deliveredMessage from "./migrations/0078_delivered_message.ts"
import workerReport from "./migrations/0079_worker_report.ts"
import sandboxGithubLogin from "./migrations/0080_sandbox_github_login.ts"
import projectUnpause from "./migrations/0081_project_unpause.ts"
import remoteService from "./migrations/0082_remote_service.ts"
import remoteServiceAccount from "./migrations/0083_remote_service_account.ts"
import perfIndexes from "./migrations/0084_perf_indexes.ts"
import dropBotConnectors from "./migrations/0085_drop_bot_connectors.ts"
import projectDefaultAccount from "./migrations/0086_project_default_account.ts"
import pipelines from "./migrations/0087_pipelines.ts"
import dropPipelines from "./migrations/0088_drop_pipelines.ts"
import routineWebhookFilter from "./migrations/0089_routine_webhook_filter.ts"
import routineDelivery from "./migrations/0090_routine_delivery.ts"

const run = Migrator.make({})

export const runMigrations = run({
  loader: Migrator.fromRecord({
    "1_init": init,
    "2_automations": automations,
    "4_thread_effort": threadEffort,
    "5_thread_access_mode": threadAccessMode,
    "6_thread_limited": threadLimited,
    "7_turn_base_tree": turnBaseTree,
    "8_messages_fts": messagesFts,
    "9_archive": archive,
    "10_agent_accounts": agentAccounts,
    "11_muse_provider": museProvider,
    "12_account_home": accountHome,
    "13_pull_request_watch": pullRequestWatch,
    "14_thread_pin": threadPin,
    "15_environments": environments,
    "16_thread_queue": threadQueue,
    "17_fts_on_completion": ftsOnCompletion,
    "18_thread_user_skills": threadUserSkills,
    "19_project_linear_review": projectLinearReview,
    "20_pull_request_guide": pullRequestGuide,
    "21_project_kind": projectKind,
    "22_environment_relay": environmentRelay,
    "23_environment_source": environmentSource,
    "25_thread_snooze": threadSnooze,
    "24_archive_shared_chats": archiveSharedChats,
    "26_fork": fork,
    "27_settings_files": settingsFiles,
    "28_thread_device": threadDevice,
    "29_listeners_pick_interface": listenersPickInterface,
    "30_side_chat": sideChat,
    "31_message_open": messageOpen,
    "32_project_actions": projectActions,
    "33_thread_draft": threadDraft,
    "34_fts_tool_titles": ftsToolTitles,
    "35_opencode_provider": opencodeProvider,
    "36_thread_scheduled": threadScheduled,
    "37_fts_cjk_grams": ftsCjkGrams,
    "38_message_part": messagePart,
    "39_thread_parent": threadParent,
    "40_remote_private_networks": remotePrivateNetworks,
    "41_thread_work_started": threadWorkStarted,
    "42_thread_settled": threadSettled,
    "43_pull_request_observed_status": pullRequestObservedStatus,
    "44_drop_thread_user_skills": dropThreadUserSkills,
    "45_magpie_provider": magpieProvider,
    "46_app_connection": appConnection,
    "47_routines": routines,
    "48_drop_pull_request_observed_status": dropPullRequestObservedStatus,
    "49_thread_device_guest": threadDeviceGuest,
    "50_thread_device_client": threadDeviceClient,
    "51_turn_end_tree": turnEndTree,
    "52_pi_provider": piProvider,
    "53_thread_interrupted": threadInterrupted,
    "54_remote_device": remoteDevice,
    "55_environment_host_key": environmentHostKey,
    "56_remote_device_source": remoteDeviceSource,
    "57_antigravity_provider": antigravityProvider,
    "58_bot_project_kind": botProjectKind,
    "59_bot_item": botItem,
    "60_worktree_archived_head": worktreeArchivedHead,
    "61_sakana_provider": sakanaProvider,
    "62_turn_checkpoints": turnCheckpoints,
    "63_thread_race": threadRace,
    "64_sandbox_machine": sandboxMachine,
    "65_thread_turn_ended_at": threadTurnEndedAt,
    "66_bot_connector": botConnector,
    "67_bot_item_conductor": botItemConductor,
    "68_bot_item_remote_target": botItemRemoteTarget,
    "69_sandbox_phase": sandboxPhase,
    "70_grok_provider": grokProvider,
    "71_project_folder": projectFolder,
    "72_project_coordination": projectCoordination,
    "73_worktree_external": worktreeExternal,
    "74_project_icon": projectIcon,
    "75_thread_last_stop": threadLastStop,
    "77_project_peer_messages": projectPeerMessages,
    "78_delivered_message": deliveredMessage,
    "79_worker_report": workerReport,
    "80_sandbox_github_login": sandboxGithubLogin,
    "81_project_unpause": projectUnpause,
    "82_remote_service": remoteService,
    "83_remote_service_account": remoteServiceAccount,
    "84_perf_indexes": perfIndexes,
    "85_drop_bot_connectors": dropBotConnectors,
    "86_project_default_account": projectDefaultAccount,
    "87_pipelines": pipelines,
    "88_drop_pipelines": dropPipelines,
    "89_routine_webhook_filter": routineWebhookFilter,
    "90_routine_delivery": routineDelivery,
  }),
}).pipe(
  Effect.tap((ran) =>
    ran.length === 0 ? Effect.void : Effect.logInfo(`migrations ran up to ${ran.at(-1)?.join("_")}`),
  ),
)
