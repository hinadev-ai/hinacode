# Device tools across machines

Status: Shipped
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

1. The agent taps a field and calls `device_type`. The simulators HinaCode creates for agents have a US keyboard layout with auto-capitalization and autocorrect off, so the text arrives as typed on any Mac.
2. It calls `device_key` with `return`, `delete`, `selectAll`, `tab`, an arrow or `escape` for keys that have no character.
3. `device_clipboard` reads the clipboard, or writes it when `text` is passed.

## Design

### 1. Install from the device's machine

Add the rpc `device.install.path` with `{ threadId, device?, path, client? }` and the response of `device.install.end`. The hub handles it with the existing `Devices.install`, which reads a local path. It routes like the other device calls and takes the client, so the hub claims the device for the caller.

`device_install` keeps one `path` parameter. When the path exists on the thread's machine, it uploads as today. When it does not and devices run on another machine, the tool sends the path to that machine instead. A path on the thread's machine wins when both have it, so existing calls behave the same. The result says which machine the build came from.

Trust boundary: a paired machine can already run threads and terminals on the hub, so naming a file on it grants nothing new. The hub still checks that the path is an existing `.app` directory or `.apk` file.

### 2. Wait for a thread on another machine

`wait_for_thread` already finds remote threads through `peers.ask("threads.list")`. For a remote thread it polls that list every three seconds until the thread is not busy or is `awaiting_approval`, with the same four minute limit, then reads it like `read_thread`. Local threads keep the in-process check, which also counts queued messages.

### 3, 4. Press keys, clipboard

New tools:

```ts
device_key: { device?, key: "return" | "delete" | "forwardDelete" | "tab" | "escape" | "up" | "down" | "left" | "right" | "selectAll", repeat?: 1..50, show? }
device_clipboard: { device?, text?: string }   // reads it, or writes `text`
```

`device_key` sends the existing `key` commands, which are key positions, so the layout does not change them. Select all is Cmd+A on iOS and Ctrl+A on Android.

Setting a field's text directly is not possible on the iOS 27 simulator without XCTest. The plan was to write the pasteboard and press select all and paste. Cmd+A works, but the guest ignores Cmd+V from the simulator's HID keyboard, with or without a hardware keyboard attached, and the edit menu that holds Paste is not in the accessibility tree. So the garbled text is fixed at its cause instead, in section 7: the slim simulator inherited the host Mac's Zhuyin layout and its text substitutions.

`simctl pbcopy` and `pbpaste` need a UTF-8 `LANG`, or they fail on non-ASCII text. The driver sets it. Android uses the emulator's gRPC clipboard.

### 5. Long press

`device_tap` gains `durationMs`, 0 to 10000. The touch stays down that long before it lifts.

### 6. Hide the keyboard

`device_keyboard` with `shown: false` calls CoreSimulator's `setHardwareKeyboardEnabled:keyboardType:error:` through simhelper, the same switch as Simulator's Connect Hardware Keyboard. The on-screen keyboard goes away, the field keeps focus, and typing still works. `shown: true` brings it back. On Android, hiding sends `KEYCODE_BACK` only while the input method is shown, and showing is not supported.

### 7. Language and keyboard at creation

`device.create` takes an optional `locale` (such as `ja-JP` or `zh-Hant-TW`), and the new tool `device_create` passes it. The simulator that agent tools create when a thread has none gets `en-US`. Simulators created from the Devices tab keep the host's settings, because a person typing through the tab may want the host's layout.

With a locale, the driver writes `AppleLanguages`, `AppleLocale` and a US-layout `AppleKeyboards` into the simulator's global preferences before its first boot, and turns off auto-capitalization, autocorrect, spelling, predictions, smart quotes, smart dashes and the double-space period through `simctl spawn defaults write` after it. The first boot rewrites `com.apple.Preferences`, so those keys only stick when written afterwards.

Known gap: typing two spaces still gives a period on iOS 27.2 even with `KeyboardPeriodShortcut` off and after a reboot.

### 8. Tap by element

Matching tries, in order, an exact label or identifier, the same ignoring case and surrounding whitespace, then a label that contains the text. When several match, the smallest frame wins, as before. When nothing matches, the error lists up to ten labels on screen.

Safari and web view content cannot be fixed this way: AXe's tree stops at the web view and holds none of the page's elements. The error says so and points at coordinates, which section 9 makes reliable.

### 9. Screenshot scale

Every screenshot result states the image size and the factor to convert, such as "The image is 600×1305 px. Multiply image pixels by 0.67 to get points." The frames keep their size, because the user's live view shares them.

### 10. One-tap approve

Not built. The pairing design deliberately never shows pending devices with an Approve button. The developer types the code the device shows, so a careless tap cannot admit a request the developer did not start ([relay end-to-end encryption](2026-11-25-relay-e2ee.md)). A one-tap button would undo that.

### 11. Android from the Devices tab

Not reproduced. On a Mac with the Android SDK, the Devices tab lists existing emulators and attaches them, and its setup checklist installs a system image and creates an emulator when there is none. Attaching one from a paired machine through the hub booted it and streamed it, and the device tools worked on it.

The gap that remains is on the agent side. No tool attaches an existing device, and `device_create` makes only iOS simulators, so an agent gets Android only when the developer attaches it first. A follow-up `device_attach` tool, which lists the hub's devices and attaches one by name, would close it.

## Out of scope

- Moving build artifacts through the relay for machines that are not paired. Paired machines are the only ones that drive devices.
- Recording video from the device.

## Verification

Each tool was driven for real on iOS 27.2 simulators created for this work, through two isolated `hinacode serve` instances on one Mac, one paired to the other as its device hub. Integration tests cover the routing of `device.install.path` and the remote wait.
