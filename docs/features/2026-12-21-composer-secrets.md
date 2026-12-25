# Secrets from the composer

Date: 2026-12-21

Agents now use a saved secret through [a command](2026-12-25-secret-command.md), not a scratch file.

## Problem

Developers paste API keys into the composer to hand them to an agent. The key then sits in the draft, in the transcript in SQLite, and in the prompt sent to the model provider. `request_secret` only helps when the agent asks first.

## User flow

1. The developer pastes text that holds a key. A card above the composer lists each detected value, masked, with a suggested name such as `OPENAI_API_KEY`.
2. They can rename each one, then press Save as secret, or Enter in a name field. Each value in the draft becomes an `@secret:NAME` chip, and focus returns to the composer.
3. Keep as text closes the card and leaves the draft as it was. Deleting the value from the draft also closes it.
4. To hand over a key without pasting it, they press the key button in the composer toolbar, enter a name and the masked value, and press Add. The chip lands at the caret.
5. The sent message shows the chip. The agent reads the value from `secrets/NAME` in its scratch directory.

## Design

- `detectSecrets` in `src/shared/secretDetection.ts` runs on the pasted plain text only. A rule table covers provider key prefixes, JWTs and Bearer tokens.
- `.env` lines are matched first, so a `KEY=value` line becomes one chip named after its key. A line counts when its key holds a word such as `TOKEN` or `PASSWORD`, when a `KEY` word holds a long random value, or when the value is a known token. Placeholders, masked values, variable references and `PUBLIC` keys are skipped.
- `secrets.attach { threadId, name, value }` routes to the thread's machine and calls `AgentRunner.saveSecret`, which `secrets.respond` now shares. It stores the value under `thread.<id>.NAME` and writes the scratch file when a turn is running, so a steered message can use it. It runs under the thread lock, which orders it against the end of a turn. Turn start and end handle the file as in [Secret storage hardening](2026-11-25-secret-storage-hardening.md).
- `@secret:NAME` is a mention kind. The name is its label, so the composer shows a chip without asking the main process which secrets exist.
- `SECRET_NAME` allows letters, digits, `_` and `-`, up to 64 characters. The rpc schema and the forms check it, and it is exactly what the mention pattern can carry.
- The agent instructions explain the mention and tell the agent to call `request_secret` with that name when the file is missing.
- The composer does not send while a save is in flight, so a slow keyring write cannot let the plaintext out.
- The phone composer offers the same card. Its native editor reports no text paste, so one edit that inserts eight characters or more counts as a paste, and only keys that were not in the draft before it are offered. The pasted values stay in memory, in `stores/pasted-secrets.ts`, so leaving the thread and coming back keeps the card.

The value travels renderer, `secrets.attach`, main, then `Secrets` and the scratch file. It never enters a message, an event or a prompt.

## Out of scope

- Detection on typed text or at send time. Only a paste opens the card, which keeps false positives low.
- Listing or deleting a thread's saved secrets, and `@` completion for them.
- Dotted names that `request_secret` accepts, such as `demo.token`. A mention that carried dots would also swallow the period ending a sentence.
- The key button on the phone, which only offers to save what was pasted.
- Until the developer answers the card, the pasted value sits in the draft in localStorage, like any pasted text.

## Verification

- `secretDetection.test.ts` pins each key shape and the lookalikes that must stay quiet.
- `Composer.component.test.tsx` covers save, keep, name checks, the key button, and Enter during a slow save.
- `server.integration.test.ts` checks that a saved secret is sealed, off disk while the thread is idle, on disk during a turn, and absent from prompts, pushes and the transcript.
- Real app: run a headless build with `HINACODE_MOCK_CLAUDE=thinking`, paste a key, save and send, then look for the value in the `message` table and in the drafts in localStorage.
