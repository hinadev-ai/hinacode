# Remote MCP services

Date: 2026-12-27

## Problem

A developer who wants an agent to use a remote MCP service has to add it to each agent and sign in there again. Each agent then holds its own tokens. In Full access a tool that spends credits runs without a question.

## User flow

1. Open Settings > Services, enter the service URL and an optional name, and press Enter.
2. Select Sign in. The browser opens the service's sign-in page, and HinaCode comes back to the front when it is done.
3. Start a turn in a Claude Code, magpie or Sakana thread. The service's tools are there under the service's name.
4. When the agent calls a tool that is not marked read-only, the thread shows the tool, its arguments and Allow, Always allow and Deny.

Settings shows whether a service is signed out, expired, not answering, or does not accept HinaCode as an app. It also lists the tools, opens each one to its full description, input schema and any title, annotations or visibility it sets, and can take back Always allow.

## Design

HinaCode is the gateway. Agents call `http://127.0.0.1:<port>/services/<name>/mcp` with the credential of their thread. `src/main/mcp/serviceRoute.ts` checks the credential, asks the user when needed, and forwards the call with the token. `src/main/services/remoteServices/` holds the sign-in, the tool list and the upstream client.

**Storage.** The `remote_service` table holds the name, URL, tool list, allowed tools and the tools that must ask. It also holds a random id for the current sign-in. HinaCode makes a new one each time a sign-in completes, so it says nothing about the account. Tokens are in `Secrets` under `service.<id>`. Without a system keyring they are plaintext, like every other secret, and the Services page says so.

**Sign-in.** OAuth with PKCE (S256), metadata discovery and dynamic client registration, built from the MCP SDK's functions. If the browser cannot be opened, the sign-in ends at once and Settings says so. HinaCode checks the state, the issuer in the metadata and the `iss` of the redirect. The SDK's own `auth()` is not used because parallel calls after expiry each spend the same rotating refresh token. Here one lock per service covers the refresh, and the new refresh token is saved before the access token is used.

**Network.** URLs need HTTPS, except on loopback. A service cannot send HinaCode, or the browser at sign-in, to a private address. The address is checked again after DNS resolves. Only the host the user typed may be private. Answers are limited by their unpacked size: 16 MB for a call and 4 MB for a tool list. A tool whose definition is nested deeper than 64 levels is left out, and Settings shows at most the first 50,000 characters of an input schema. A URL that seems to carry a key is refused, because HinaCode stores and shows URLs as plain text. The check goes by parameter names and random-looking values, so it can miss one.

**Approval.**

| Tool                   | Supervised | Auto and Full access |
| ---------------------- | ---------- | -------------------- |
| Claims to be read-only | Asks       | Runs                 |
| Any other tool         | Asks       | Asks                 |
| Always allowed         | Runs       | Runs                 |

The read-only mark is the service's own claim, and the prompt says so. The mark counts at once only for the tools in the first list that has any. A tool that appears or returns later, becomes visible to agents later, gets the mark later, or changes while it has the mark keeps asking until the user accepts it in Settings. Ask again in Settings ends Always allow, and a read-only tool then asks in every mode until the user accepts it there or picks Always allow. Always allow covers one tool in every thread, with any arguments and any number of calls. It ends when HinaCode sees that the service changed the tool's title, description, input, annotations or visibility to agents. It also ends when the user signs out and every time a sign-in completes, even with the same account. A token refresh keeps it, and so does a sign-in that fails or is cancelled. It does not come back if the service undoes the change.

Before a tool runs without a question, HinaCode reads the tool list again if it is over a minute old. It asks if the list cannot be read or the tool changed. After the user answers, it reads the tool again and asks once more if the definition is not the one on the card, or if the user signed in again while the card was open. If the list is over a minute old and cannot be read then, the tool does not run and Always allow is not saved. A token refresh does not affect an open card. So a change can go unnoticed for up to a minute. These checks compare what the service says about its tools. HinaCode cannot see what a tool really does, and a service can change that without changing its labels. The prompt lists short arguments first, says when more is below the visible part, and shows invisible and bidirectional characters as escapes. A call whose arguments are over 200,000 characters does not ask and does not run. A call that nobody can answer does not run. The gateway decides alone, because Claude Code does not consult `canUseTool` in Full access. In the other modes `canUseTool` lets a tool through only when the CLI reports that HinaCode's own in-process server provides it. The tool's name is not enough, because a server in the user's or the repository's config can produce the same one.

**Failures.** Each call opens its own upstream session, so one broken stream cannot fail another thread's call. HinaCode refreshes the token before it sends a call and never sends a call twice. A call the user stops during that refresh is not sent. Calls share one refresh, and signing out does not wait for it. Redirects of a call are refused. After any failure once a call was sent, including a 401, the agent is told that the tool may have run. The exception is an error the service itself returns, which the agent gets as it is. A stream that closes early is resumed from its last event. After 20 resumes in a row without a new event, the call counts as lost. If a service repeats the access token in an answer, HinaCode replaces it before the agent sees it. In a tool list, HinaCode replaces it before storing the list. When a service is down, agents still see its last tool list and get an error from the call.

**MCP Apps.** Tool `_meta`, result `_meta` and `structuredContent` pass through unchanged. A tool whose `_meta.ui.visibility` lacks `model` is not offered to the agent. HinaCode does not advertise the `io.modelcontextprotocol/ui` extension, because it cannot render it yet. `CLIENT_CAPABILITIES` in `upstream.ts` is the one place to add it, and a `ui://` read can use the same signed-in session helper as `listTools`.

## Out of scope

- Other agents, paired machines and cloud sandboxes. The gateway listens on this computer only.
- Plugin packages, skills and switches per project.
- Rendering MCP Apps.
- Services that keep state in the MCP session, since each call has its own.
- Services without OAuth metadata, S256 or dynamic registration.

## Verification

`startMockService` in `src/main/services/remoteServices/testing.ts` is a local OAuth and MCP server with rotating refresh tokens. `RemoteServices.integration.test.ts` covers sign-in, parallel refresh, revocation and outages. The "remote services" group in `src/main/mcp/server.integration.test.ts` covers credentials and approval.

To check the app, start an instance with `scripts/instance/launch.sh`, run the mock service, add its URL in Settings > Services and sign in. Then ask a Claude Code thread in Full access to call `list_models` and `generate_video`. Only the second one asks.
