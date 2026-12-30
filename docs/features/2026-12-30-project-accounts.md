# Project accounts

Date: 2026-12-30

## Problem

A developer with a work and a personal Claude Code or Codex account can set only one "Account for new threads" in Settings. A thread in a company repository starts on the personal account whenever they forget to switch, and a side project uses the company plan. Every new thread is another chance to pick the wrong one.

## User flow

1. The developer adds a second account in Settings, Accounts, as before.
2. In a folder's **Edit** dialog, or in a project's settings, **Accounts** lists each agent that has an added account. Each row starts at **Same as Settings (Personal)**. The developer picks **Work** for Claude Code. The folder dialog saves with its Save button. Project settings save at once.
3. A new thread in that folder or project starts on Work. Switching the thread to Codex starts it on the project's Codex account, or on the Settings one when the project picks none. Switching back to Claude Code returns to Work.
4. The composer's model button names the account whenever the agent has more than one, so the developer sees "Work" before the first message. The account tabs in the model picker still switch it for that thread, and Alt+H and Alt+L move between them.
5. Picking **Same as Settings** clears the choice.

## Design

- `Project.defaultAccount` is an optional map from agent to account id, `{ claude?, codex? }`. It is stored as JSON in `project.default_account`, migration `0086_project_default_account`, default `{}`. Only Claude Code and Codex have added accounts. A missing key means the Settings default.
- `projects.update` takes `defaultAccount` as a patch. A string sets an agent's account, `null` clears it, and an agent left out keeps its value. Folders, chats and projects all accept it.
- `Threads.projectAccount(scope, provider)` finds the account. It reads the project that owns the thread first, then the thread's folder. The owning project comes first because it names the workstream, and several workstreams can share a folder. It skips an id whose account was removed or belongs to another agent, so a removed account falls back without failing thread creation. When neither picks one, `Settings.defaultAccount` applies as before.
- `Threads` uses it when it creates a thread or a draft and when a thread switches agent. `AgentRunner.listProjectCommands` uses it, so slash commands come from the same account's home.
- Picking an account for an unsent thread still makes it the Settings default, unless the thread's folder or project picks an account for that agent. Changing an unsent thread's model, effort or access no longer saves its account. Otherwise an account the thread got from its project could reach Settings after the project's choice was cleared.
- The MCP tool `create_project` takes `accounts`, the same map with ids from `list_accounts`. It refuses an id that is not an account of that agent, and an agent name it does not know, before anything is created. No MCP tool changes an existing project's properties, so there is nothing else to extend.
- `ProjectAccountsField` renders the selects in both dialogs. An id whose account is gone shows as **Same as Settings**.
- `defaultAccount` is optional on `Project`, and schema decoding drops unknown keys. An older client ignores the field. An older paired machine drops it from `projects.update` and keeps starting threads on its Settings default. Both dialogs compare the saved project with the change and ask the user to update HinaCode on that machine, as other project settings do.
- Account failover, which is being built separately, should try `Threads.projectAccount` before the account with the most quota left, so a limited thread moves to the project's account first.

## Out of scope

- A project account that is added but signed out. The thread starts on it and shows the sign-in notice, as a signed-out Settings default does today. Falling back would bill an account the user did not pick, which [agent accounts](2026-10-12-agent-accounts.md) rules out, and checking the login on every new thread would run the agent's CLI each time.
- Choosing accounts while adding a folder. The field is in the Edit dialog only, because a new folder has no threads yet.
- Project settings on the phone. The phone shows each thread's account, which the desktop has already chosen.
- Moving existing threads when a project's account changes. Only new threads and agent switches use it, as with the Settings default.

## Verification

In the app, add a second Claude Code account, pick it in a folder's Edit dialog, and open a new thread in that folder. The model button shows the account's name. A new thread in another folder shows the Settings account. Removing the account sends new threads in the folder back to the Settings account.

- `AgentAccounts.integration.test.ts` covers create, draft, owning project, an agent switch and back, a switch that also changes the owning project, and a removed or cleared account.
- `ipc.integration.test.ts` checks when an unsent thread's account becomes the Settings default.
- `server.integration.test.ts` checks that `create_project` stores `accounts`, that the conversation starts on it, and that an unknown id creates nothing.
- `ProjectAccountsField.component.test.tsx` and `ComposerControls.component.test.tsx` cover the selects and the account on the model button.
