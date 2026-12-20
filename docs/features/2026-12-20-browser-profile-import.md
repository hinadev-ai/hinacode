# Sign in to the in-app browser with a browser profile

Date: 2026-12-20

## Problem

The [in-app browser](2026-10-13-in-app-browser.md) runs in its own `persist:browser` session, so it starts signed out of everything. A developer checking a page behind a login has to sign in again inside HinaCode, often through SSO and a second factor, even though their everyday browser is already signed in.

## User flow

1. In the Browser view, click the key button next to the viewport menu.
2. The menu lists every Chrome, Arc, Brave, Edge, Vivaldi and Chromium profile on the Mac by the name the browser gives it, such as "Google Chrome (Work)".
3. Picking one copies that profile's cookies into the in-app browser. macOS asks once for Keychain access to the browser's "Safe Storage" key; the toast says so while it waits.
4. The toast reports how many cookies were copied, and the current tab reloads signed in. The cookies persist with the rest of the session.

The source browser can stay open.

## Design

`src/main/browserProfiles.ts` does the work in the main process, because only the main process can write to an Electron session.

- **Discovery.** A table maps each browser to its folder under `~/Library/Application Support` and its Keychain service and account. Profiles come from `profile.info_cache` in the browser's `Local State`. Only directories that are plain names and hold a cookie database (`Network/Cookies`, or `Cookies` in older layouts) are listed.
- **Request shape.** The renderer sends `{ browser, directory }`, where `browser` is a literal from that table. The main process accepts it only if discovery lists the same profile, so the renderer cannot point it at another path.
- **Reading.** The cookie database is copied to a temporary directory first, so a running browser's lock does not block the read. Rows are read with `node:sqlite`. Expiry is converted from microseconds since 1601 in SQL, because the raw value exceeds JavaScript's safe integer range.
- **Decryption.** The key is PBKDF2-SHA1 of the Keychain password with salt `saltysalt` and 1003 iterations, used for AES-128-CBC with an IV of 16 spaces after the `v10` prefix. From database version 24, the plaintext starts with the SHA-256 of the host, which is checked and stripped. Partitioned cookies (non-empty `top_frame_site_key`) and values that do not decrypt are skipped. If nothing decrypts, the import fails with a message instead of reporting zero cookies.
- **Writing.** Each cookie goes through `session.cookies.set`. A leading dot on `host_key` becomes `domain`; host-only cookies omit it, since Electron widens any domain it is given and rejects `__Host-` cookies that carry one. SameSite 0, 1 and 2 map to `no_restriction`, `lax` and `strict`; anything else stays `unspecified`.
- **Keychain.** The password is read with `security find-generic-password -w`, which needs no native module. Exit codes 51 and 128 mean the user denied access, and 44 means the item does not exist; each becomes a readable error.

`browser.profiles` and `browser.importProfile` are desktop-only RPCs. Without a desktop they return an empty list and zero cookies, and the button stays local to the `<webview>` browser.

## Out of scope

- Windows and Linux. Windows Chrome uses app-bound `v20` encryption that other apps cannot unwrap, and Linux needs the Secret Service.
- Firefox and Safari. Firefox stores cookies in plain `cookies.sqlite`, and Safari needs Full Disk Access to read `Cookies.binarycookies`.
- Local storage, passwords and partitioned cookies.
- Cloud threads, whose browser runs on the remote host.
- Keeping the two browsers in sync. The import is a one-time copy.

## Verification

`browserProfiles.integration.test.ts` builds a Chrome folder with an encrypted cookie jar and checks discovery, decryption, the cookie fields Electron receives, and the refusal of an unlisted directory.
