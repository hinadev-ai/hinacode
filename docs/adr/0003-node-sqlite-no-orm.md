# 0003. node:sqlite through @effect/sql, no ORM

## Context

`better-sqlite3` requires a native rebuild for every Electron ABI and headless Node target. Every table, numbered migration, and synchronous transaction assumption in `src/main` couples directly to the SQLite driver and query layer.

## Decision

Use Node's built-in `node:sqlite` through `@effect/sql-sqlite-node`, with WAL and foreign keys on. Columns are `snake_case` in SQL and `camelCase` in TypeScript. Migrations are numbered files in `src/main/db/migrations/`, and queries are hand-written SQL decoded through `SqlSchema`.

## Consequences

- No native SQLite addon compiles for Electron or `hinacode serve`, and queries run synchronously on one connection with no ORM translation layer.
- Widening a `CHECK` constraint requires a table rebuild migration, so avoid tight `CHECK` enums on columns expected to grow.
