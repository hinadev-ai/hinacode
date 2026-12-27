# Remote MCP services

Date: 2026-12-27

## Problem

A developer who wants an agent to use a remote MCP service has to add it to each agent and sign in there again. Each agent then holds its own tokens. In Full access a tool that spends credits runs without a question.

## User flow

1. Open Settings > Services, enter the service URL and an optional name, and press Enter.
2. Select Sign in. The browser opens the service's sign-in page, and HinaCode comes back to the front when it is done.
3. Start a turn in a Claude Code, magpie or Sakana thread. The service's tools are there under the service's name.
4. When the agent calls a tool that is not marked read-only, the thread shows the tool, its arguments and Allow, Always allow and Deny.

Settings shows whether a service is signed out, expired, not answering, or does not accept HinaCode as an app. It also lists the tools and can take back Always allow.

## Design

HinaCode is the gateway. Agents call `http://127.0.0.1:<port>/services/<name>/mcp` with the credential of their thread. `src/main/mcp/serviceRoute.ts` checks the credential, asks the user when needed, and forwards the call with the token. `src/main/services/remoteServices/` holds the sign-in, the tool list and the upstream client.

**Storage.** The `remote_service` table holds the name, URL, tool list and allowed tools. Tokens are in `Secrets` under `service.<id>`.

**Sign-in.** OAuth with PKCE (S256), metadata discovery and dynamic client registration, built from the MCP SDK's functions. HinaCode checks the state, the issuer in the metadata and the `iss` of the redirect. The SDK's own `auth()` is not used because parallel calls after expiry each spend the same rotating refresh token. Here one lock per service covers the refresh, and the new refresh token is saved before the access token is used.

**Network.** URLs need HTTPS, except on loopback. A service cannot send HinaCode to a private address through metadata or a redirect. The address is checked again after DNS resolves. Only the host the user typed may be private.

**Approval.**

| Tool                   | Supervised | Auto and Full access |
| ---------------------- | ---------- | -------------------- |
| Claims to be read-only | Asks       | Runs                 |
| Any other tool         | Asks       | Asks                 |
| Always allowed         | Runs       | Runs                 |

The read-only mark is the service's own claim, and the prompt says so. Always allow covers one tool in every thread, with any arguments and any number of calls. It ends when the service changes the tool's title, description, input or annotations. A call that nobody can answer does not run. The gateway decides alone, because Claude Code does not consult `canUseTool` in Full access.

**Failures.** Each call opens its own upstream session, so one broken stream cannot fail another thread's call. A call that was sent and lost is not sent again, and the agent is told that it may have run. When a service is down, agents still see its last tool list and get an error from the call.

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
