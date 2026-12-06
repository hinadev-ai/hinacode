# Device tools across machines

Status: Building
Date: 2026-12-06

## Problem

An agent on a Linux machine verified a React Native change on an iOS simulator that runs on a paired Mac. The device tools worked, but every step around them had friction:

1. `device_install` takes a path on the thread's machine. iOS cannot be built on Linux, so the build exists only on the Mac. The Linux thread had to ask a second thread on the Mac to run `xcodebuild` and `xcrun simctl install` for every change.
2. `wait_for_thread` refuses threads on another machine, so the agent waited for the Mac thread with sleeps and `read_thread` polling.
3. `device_type` sends hardware key presses through the simulator's keyboard layout. With a Zhuyin layout the text came out garbled, a backspace arrived as a space, and iOS turned a double space into a period.
4. There is no way to read or write the device clipboard.
5. There is no long press. The agent faked one with a zero-distance `device_swipe`.
6. There is no way to dismiss the on-screen keyboard. The agent dragged the list instead.
7. The slim simulator always starts with its default language, region and keyboards, so results depend on them.
8. Tapping by `element` fails for Safari web content and some buttons.
9. The screenshot is 600 px wide for a 402 pt screen, so a point read off the image is wrong by half.
10. Pairing the phone app sat at "awaiting approval" until the code was found in Settings or approved from the CLI.
11. The Devices tab cannot attach an Android emulator.

## User flow

Remote build, from the Linux thread:

1. The agent calls `create_thread` with `machine` set to the Mac and asks it to build the app.
2. It calls `wait_for_thread` on that thread. The call blocks until the Mac thread stops, up to four minutes, like it does for a local thread.
3. It calls `device_install` with the `.app` path the Mac thread reported. The path does not exist on Linux, so HinaCode installs it from the Mac, where the simulator runs.

Text input:

1. The agent taps a field and calls `device_set_text` with the text. The field's contents are replaced with it, whatever the keyboard layout.
2. It calls `device_key` with `return`, `delete`, `selectAll`, `tab`, an arrow or `escape` for keys that have no character.
3. `device_clipboard` reads the clipboard, or writes it when `text` is passed.

## Design

### 1. Install from the device's machine

Add the rpc `device.install.path` with `{ threadId, device?, path, client? }` and the response of `device.install.end`. The hub handles it with the existing `Devices.install`, which reads a local path. It routes like the other device calls and takes the client, so the hub claims the device for the caller.

`device_install` keeps one `path` parameter. When the path exists on the thread's machine, it uploads as today. When it does not and devices run on another machine, the tool sends the path to that machine instead. A path on the thread's machine wins when both have it, so existing calls behave the same. The result says which machine the build came from.

Trust boundary: a paired machine can already run threads and terminals on the hub, so naming a file on it grants nothing new. The hub still checks that the path is an existing `.app` directory or `.apk` file.

### 2. Wait for a thread on another machine

`wait_for_thread` already finds remote threads through `peers.ask("threads.list")`. For a remote thread it polls that list every three seconds until the thread is not busy or is `awaiting_approval`, with the same four minute limit, then reads it like `read_thread`. Local threads keep the in-process check, which also counts queued messages.

### 3, 4. Set text, press keys, clipboard

New tools:

```ts
device_set_text: { device?, text: string, show? }  // replaces the focused field's text
device_key: { device?, key: "return" | "delete" | "forwardDelete" | "tab" | "escape" | "up" | "down" | "left" | "right" | "selectAll", repeat?: 1..50, show? }
device_clipboard: { device?, text?: string }        // reads it, or writes `text`
```

`device_set_text` writes the text to the device pasteboard, then presses select all and paste as keyboard shortcuts. Shortcuts use key positions and modifiers, not the layout's characters, so the text arrives intact. The new `DeviceCommand` kinds are `pasteboard` and `shortcut`. `device_type` stays for typing that apps must see as key presses.

`simctl pbcopy` and `pbpaste` need a UTF-8 `LANG`, or they fail on non-ASCII text and leave the pasteboard empty. The driver sets it. Android uses `cmd clipboard` where the OS has it.

### 5. Long press

`device_tap` gains `durationMs`, 0 to 10000. The touch stays down that long before it lifts.

### 6. Dismiss the keyboard

`device_key` with `escape` asks the focused responder to resign on iOS when the hardware keyboard is attached. Where that does not hide it, `device_button` gains `hideKeyboard`, which on iOS taps the keyboard's dismiss key found in the accessibility tree and on Android sends `KEYCODE_BACK` only while the IME is shown.

### 7. Language and keyboards at creation

`device.create` takes an optional `locale` (BCP 47, such as `ja-JP`) and `keyboards` (iOS keyboard ids such as `ja_JP-Kana@sw=Kana`). After `simctl create` and before the first boot, the driver writes `AppleLanguages`, `AppleLocale` and `AppleKeyboards` into the simulator's global preferences. The thread MCP tools get a `device_create` tool with the same options, for when the agent needs a specific setup.

### 8. Tap by element

Matching tries, in order, an exact label or identifier, the same ignoring case and surrounding whitespace, then a label that contains the text. When several match, the smallest frame wins, as today. When nothing matches, the error lists up to ten nearby labels, so the agent can retry without a separate `device_describe_ui`.

### 9. Screenshot scale

Every screenshot result states the image size and the factor to convert, such as "The image is 600×1305 px. Multiply image pixels by 0.67 to get points." The frames keep their size, because the user's live view shares them.

### 10. One-tap approve

The Devices tab shows a banner when a device waits for approval, with the device name and code and an Approve button that calls `remote.devices.approve`. Settings keeps its list.

### 11. Android from the Devices tab

Designed in its own document: `docs/features/2026-12-06-android-from-devices-tab.md`.

## Out of scope

- Moving build artifacts through the relay for machines that are not paired. Paired machines are the only ones that drive devices.
- Recording video from the device.

## Verification

Each tool is driven for real on a slim simulator created for this work, through an isolated HinaCode build. Integration tests cover the routing of `device.install.path` and the remote wait.
