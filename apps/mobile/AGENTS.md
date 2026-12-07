## Expo SDK docs first

Expo ships breaking API changes across SDK releases. Before touching any Expo or React Native API:

1. Read the major `expo` version in `package.json`.
2. Check `https://docs.expo.dev/versions/v<major>.0.0/` or `https://docs.expo.dev/llms.txt` instead of relying on training memory.

## Workspace & Testing

This app sits outside the root pnpm workspace and keeps its own lockfile. `packageManager` pins `pnpm@12.10.1` to match the root. Run `pnpm install` both here and at the repository root so `tsc` resolves `effect` types from `src/shared`.

Run `pnpm lint`, `pnpm exec tsc --noEmit`, and `pnpm --dir ../.. exec vitest run --project mobile` before declaring mobile work done.

## Native builds

There is no EAS config; builds run locally through the `pnpm` scripts in `package.json` (`README.md` covers required host environment).

- Expo Go cannot run this app because replies render through `react-native-enriched-markdown`, a native Fabric component. Rebuild the dev client with `pnpm ios` or `pnpm android` after adding native dependencies, and add SDK-compatible packages via `pnpm exec expo install <package>`.
- `ios/` and `android/` are Continuous Native Generation artifacts (`pnpm install:ios` and `pnpm install:android` run `expo prebuild` and restore `app.json` and `package.json`). Configure native behavior in `app.json` and config plugins.
