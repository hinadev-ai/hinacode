# Releasing

Use this to publish HinaCode for macOS (arm64), Windows (x64) and Linux (x64) as a GitHub release of this repository, where installed apps pick it up as an update.

The `Build` workflow builds macOS on GitHub's `macos-latest` runner, and Linux and Windows on `ubuntu-latest` in the `electronuserland/builder:24-wine` image. A pull request that changes packaging gets unsigned builds as workflow artifacts. A `v*` tag gets a signed, notarized macOS build and a release.

## Steps

1. Once, add these repository secrets:

   | Secret                     | Value                                                                       |
   | -------------------------- | --------------------------------------------------------------------------- |
   | `MAC_CERTIFICATE_P12`      | The Developer ID Application certificate exported as `.p12`, base64 encoded |
   | `MAC_CERTIFICATE_PASSWORD` | The `.p12` password                                                         |
   | `APPLE_API_KEY_P8`         | The contents of `AuthKey_XXXX.p8`                                           |
   | `APPLE_API_KEY_ID`         | The key id                                                                  |
   | `APPLE_API_ISSUER`         | The issuer uuid                                                             |
   | `CLOUDFLARE_API_TOKEN`     | A Cloudflare API token with the "Edit Cloudflare Workers" template          |

   The workflow's own `GITHUB_TOKEN` creates and publishes the release, since it lives in this repository.

2. Tag a commit on `main` and push the tag. The tag is the version; `package.json` is not bumped.

   ```sh
   git tag v0.2.0 origin/main && git push origin v0.2.0
   ```

   The `draft` job creates a draft release with notes generated from the pull requests merged since the previous `v*` tag. Each build job writes the tag's version into `package.json` before packaging. The build jobs upload the DMG, the macOS zip, the Windows installer, the AppImage, their blockmaps, and `latest-mac.yml`, `latest.yml` and `latest-linux.yml` into it, and the `release` job publishes it. Installers skip Actions artifact storage, so its quota cannot block a release. If a build job fails, rerun the failed jobs; the upload replaces assets already in the draft.

3. The `npm` job then publishes the same version to npm as `hinacode`, for `npx hinacode serve` (see `cloud.md`). It publishes the staged server package in `dist-npm`, never the repository root, which is private. It authenticates with npm trusted publishing, which npm only lets you configure on a package that exists. So once, by hand, from a clean checkout of the tag:

   ```sh
   npm pkg set version=0.1.0-alpha.9 && pnpm build:server && pnpm stage:server && pnpm verify:server && npm publish ./dist-npm --tag latest
   ```

   Then on npmjs.com, under the package's Settings > Trusted publishing, add GitHub Actions with this repository and the workflow `build.yml`.

4. The `executable` job builds `hinacode-<platform>-<arch>.tar.gz` for `linux-x64`, `linux-arm64` and `darwin-arm64`, each on its own runner with Node 26, boots it with `pnpm verify:exe`, and uploads it into the draft. The `release` job waits for it.

5. The `web` job deploys `apps/web` to `code.hinacode.app` with `wrangler deploy`, after the release is published.

For a local build without signing or publishing, run `CSC_IDENTITY_AUTO_DISCOVERY=false pnpm dist -c.mac.notarize=false`. It builds for the current platform, and the output lands in `dist/`.

## The oxlint plugin

`packages/oxlint-plugin-hinacode` ships to npm on its own version, separate from the app's tags. Bump `version` in its `package.json`, then publish with pnpm, not npm, because only pnpm applies `publishConfig.exports`:

```sh
pnpm --filter oxlint-plugin-hinacode publish
```

`prepack` builds `dist/` first. The repository itself keeps linting with `src/` through the workspace link, so a rule change takes effect here without a build. To check a release before it goes out, run `pnpm --filter oxlint-plugin-hinacode pack`, install the tarball in a project outside this checkout, and run `oxlint` there.

## If it goes wrong

- **The app quits at startup with `ERR_MODULE_NOT_FOUND`.** A main-process import pulls in a package that is not packaged. electron-vite leaves every package in `dependencies` external, and electron-builder packages exactly those, so `dependencies` lists only what must load from its own files: `node-pty` and `playwright-core`, the same externals as `scripts/server-package.ts`. Every other package is a `devDependency` that Vite bundles into `out/main` or the renderer. A package in `dependencies` ships whole, with every build format and its own dependency tree, where the bundle keeps only the code main imports. That is how `app.asar` reached 92 MB. The macOS-only native addons stay in `optionalDependencies` and `externalizeDeps.include`.
- **A thread says its agent is not installed.** The app ships no agent CLI. It runs the user's own `claude`, `codex` or `muse`, found with `which <name>` on the PATH that main reads from `$SHELL -ilc`, since an app opened from the Dock gets launchd's minimal PATH. The desktop starts from the PATH it saved in `<dataDir>/shell-path` and refreshes it in the background, so a CLI on a new PATH entry is found a few seconds after launch, or on the next launch. Run `$SHELL -ilc 'command -v <name>'` in a terminal; if it misses, add the CLI's directory to PATH in the shell's rc file.
- **Installed apps do not update.** Check that the release is published, not a draft, and that it has the `latest*.yml` for that platform. Squirrel.Mac also refuses a build signed with a different identity than the running app. On Linux the updater needs the `APPIMAGE` variable, so it only works when the AppImage file itself runs, not an `--appimage-extract` copy, and Settings reports the build as unable to update. Running the file needs `libfuse.so.2`, which some distributions leave out (`fuse2` on Arch). Keep the version out of the filename, so an update replaces the same path.
- **A Linux update fails with `spawnSync mv ENOTCONN` and the AppImage is gone.** Versions up to `0.3.0-alpha.37` delete the old AppImage before they move the new one, and a dead `/tmp/.mount_*` folder left in PATH by a crash stops the move. The download is still in `~/.cache/hinacode-updater/pending/`; move it back to where the app was. To avoid it before updating from such a version, run `fusermount -uz` on each `/tmp/.mount_*` folder, of any app, that `ls` reports as `Transport endpoint is not connected`. Later versions carry `patches/electron-updater@6.8.9.patch`; drop it when moving to electron-updater 7, which has the fix.
- **`npx hinacode serve` fails with `ERR_MODULE_NOT_FOUND` or `does not provide an export named` from `electron`.** Code that `daemon.ts` loads imported `electron`, or the bundle left a package external that the staged manifest does not list. Keep Electron in `index.ts`, `ipc.ts`, `updater.ts` and `notificationPermission.ts`, and pass what the shared code needs through `app.ts`. Run `pnpm build:server && pnpm stage:server && pnpm verify:server`. It installs the staged package away from the checkout and boots it, so a missing dependency fails there instead of on a user's server.
- **The Windows build fails in `wine`.** It needs real x64. Wine crashes under Docker's x64 emulation on Apple Silicon, so build Windows in CI.
