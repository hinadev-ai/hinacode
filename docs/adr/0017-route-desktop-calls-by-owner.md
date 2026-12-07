# 0017. The desktop routes each call by who owns its ids

## Context

[ADR 0016](0016-cloud-daemon-and-dumb-relay.md) pins every thread to the machine where its project lives. HinaCode's job is to show which agent needs a human, so a thread waiting on a remote server cannot hide behind an "active environment" switch. Passing `environmentId` and entity `id` pairs everywhere instead makes every store, atom, and call site across desktop, phone, and web environment-aware. Changing how RPC calls address machines touches every call site and store in the codebase.

## Decision

Clients show every connected machine at once with no active environment. Thread, project, worktree, terminal, and routine IDs are UUIDs, so the client routes each RPC call by which machine owns the ID in its payload, learned from each machine's lists and pushes.

`src/shared/routes.ts` types a `Record<RpcMethod, Route>` covering `client`, `all`, `owner`, `named`, and `devices`, so a new RPC method fails typechecking until it declares a route. Only `named` methods take an explicit `environment` from the UI, in the places where the user already picks a machine: settings, adding a project, models, and accounts.

## Consequences

- Client stores stay keyed by plain entity IDs because UUIDs do not collide across machines.
- Workspace roots are filesystem paths rather than UUIDs, so a remote project at the exact same path as a local project claims `git.*` and `fs.*` calls for that path.
- The in-memory owner index rebuilds from lists at boot and reconnect. Unclaimed IDs route to the local machine, and offline machines answer merged lists from their last cached reply.
- Revisit if threads need to migrate between machines or if checkouts across machines share one project ID.
