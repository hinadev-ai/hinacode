# 0013. Agent tools through MCP, not SDK tool calling

## Context

HinaCode gives agents built-in tools such as `link_pull_request`, `request_secret`, `create_thread`, `publish_artifact`, `device_*`, `linear_*`, and `run_agent`. Each agent SDK defines custom tools differently or not at all, while every supported agent connects to an HTTP MCP server. At the same time, an app-wide MCP token or query-string thread ID lets one agent act as another thread or leaks secrets in `argv`, and sharing one server with external OAuth apps risks exposing local-only tools to public callers. Changing the tool transport or credential boundary rewrites every tool and every provider adapter.

## Decision

- Agent tools live on one built-in HTTP MCP server in `src/main/mcp/` listening on `127.0.0.1` only. We do not define tools through provider-specific SDK APIs.
- Each thread receives an in-memory `<threadId>.<secret>` bearer credential in the `Authorization` header. The server derives `CallingThread` from that credential alone, compares secrets with `timingSafeEqual`, and rejects deleted threads. Claude reaches the server through an in-process forwarder, and other providers receive the URL and header through config or stdin rather than `argv`.
- Outside apps reaching HinaCode over the relay use a separate OAuth MCP server in `src/main/apps/` with project- and thread-only tools. See [app connections](../features/2026-11-10-app-connections.md).
- Remote MCP services that the user adds are reached through a gateway at `/services/<name>/mcp` on the same loopback server, with the same thread credential. The gateway holds the sign-in and asks the user before a tool runs. See [remote MCP services](../features/2026-12-27-remote-mcp-services.md).

## Consequences

- Each tool is implemented once and works in every provider, and an agent cannot act on behalf of another thread.
- We depend on each provider's MCP client behavior, such as overriding Codex's default 60 s `tool_timeout_sec` and mapping its MCP approval elicitations.
- Thread credentials last in memory until thread deletion or restart and do not isolate threads from a compromised process running as the same OS user.
