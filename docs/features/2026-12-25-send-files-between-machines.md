# Send files between machines

Date: 2026-12-25

## Problem

A developer with two paired machines has a build, a log or a video on one and needs it on the other. HinaCode already connects the machines, but moving the file takes `scp`, a cloud drive or a chat app.

## User flow

1. The developer runs "Send files to machine…" from the command palette and picks files. They can also choose "Send to machine…" in the file explorer menu or press the button in the file viewer.
2. The dialog lists the files and the paired machines. Offline machines are listed but cannot be chosen. When only one machine is connected, it is already chosen. Focus starts on the machines: arrow keys choose, Tab reaches Send.
3. A notice shows the current file, its progress and Cancel.
4. When it is done, the notice lists the final paths, each with a copy button. If the files came to this machine, it also has Show in folder.
5. After a failure the notice says why and offers Retry, which skips files that already arrived.

An agent does the same with `send_files { paths, machine, folder? }` and gets the final paths back.

## Design

`FileSender` runs on the machine that starts the transfer and serves both the UI and the MCP tool. `FileReceiver` runs on the target and trusts nothing the sender says.

```text
FileSender                                   FileReceiver (target)
  files.receive.begin { name, size, folder? }  → checks folder, space, name; opens .hinacode-<id>.part
  files.receive.chunk { id, offset, data }     → appends, hashes
  files.receive.end   { id, sha256 }           → checks size and hash, then gives the file its name
```

- The calls travel over the existing encrypted link, direct or through the relay. The relay forwards ciphertext and cannot read names or content. Chunks are base64, so it carries about a third more bytes than the file holds.
- Chunks are 64 KiB. The sender keeps more of them in flight while answers come back quickly and fewer when they start to queue, so a chat message waits behind a few chunks instead of seconds of data.
- A file in a project on another machine is pulled with `fs.readChunk` and passed on, so the developer can send from any machine they see.
- A cloud reaches the developer's other machines through the connected desktop. A transfer stays with the desktop it started through.
- The largest file is 10 GB. Free space on the target is checked before the first byte.

### Trust boundary

The target decides where files go:

- The default is `Downloads/HinaCode`. A named folder must already exist and, after symlinks are resolved, sit inside a project folder or thread workspace the target knows. `.git` is refused.
- Names lose path parts, control and direction characters, and characters or device names that Windows reserves.
- An existing file is never replaced. The new one gets a number, and a hard link claims the name so that two transfers cannot race for it.
- Files are written without the execute bit and are never opened.

The sender refuses symbolic links and folders. `send_files` also refuses files private to HinaCode or to another thread. That check runs on the opened file, so swapping a folder for a symlink does not get around it.

`send_files` asks for approval every time in supervised mode and cannot be allowed for the session. Apps connected over OAuth do not get it.

### Lost connections and older versions

A short drop heals itself, because calls wait up to a minute for the link. After that the transfer fails. The target deletes a partial file once it has been idle for three minutes. If HinaCode was killed during the transfer, the partial goes with the first transfer into that folder after a day.

An older HinaCode does not know `files.receive.begin` and answers with an error, which becomes "Update HinaCode there". The new fields in the `hub` and `ask` frames are optional, and older versions ignore them.

## Out of scope

- Folders and permanent syncing.
- Resuming partway, and queueing for an offline machine.
- Choosing files on the phone.
- A prompt on the target. A paired device can already run commands there, so writing a file adds no new power.

## Verification

- `FileReceiver.integration.test.ts` covers names, collisions, destination checks, hashes and cleanup.
- `crossMachine.integration.test.ts` runs both services over a real connection: several files, retry, cancel, a cloud sending through a desktop, forged folders and private files.
- `SendFilesDialog.component.test.tsx` covers focus, offline machines, progress and failure.
- Real app: pair two isolated instances, send a file over 1 GB, compare SHA-256, and watch the latency of other calls. Cut the link midway, fill the target disk, and pair an older release.
