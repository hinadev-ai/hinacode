# Interactive replies

Status: Off by default, in Settings, Experimental
Date: 2026-12-27

## Problem

A reply can only be text. When a developer asks to compare plans, filter failures or fill in release details, the agent prints a static table and they send another message for every change. Artifacts can do this, but they open beside the thread, take longer to write and need a WebView on the phone.

## User flow

1. The developer turns on Settings, Experimental, Interactive replies.
2. They ask something that suits controls. The agent answers in Markdown with a `ui` code block in it.
3. The app draws the block as it arrives. Each control works as soon as its own code is complete, and keeps its value while the rest streams.
4. A button that calls `reply(text)` shows the exact message with Send and Cancel. Nothing goes to the agent until the developer presses Send.

Every block carries the label "Made by the agent" above the area the agent draws in, so a block cannot pass as one of HinaCode's own prompts.

All controls are native elements or Base UI components, so Tab, arrow keys, Space and Enter work. Tables that scroll sideways take focus.

## Design

### Three approaches

|                   | Declarative elements, fixed actions                                  | JSX and JavaScript, host draws the tree       | An iframe per message                                          |
| ----------------- | -------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| Safety            | Best. No model code runs.                                            | Code runs in QuickJS with two host functions. | Depends on the frame's policy. Pages can load CDN files today. |
| Streaming         | Good                                                                 | Good, with a compiler that closes open tags   | Poor. Scripts come last and an update reloads the page.        |
| Phone             | Native                                                               | Native, but QuickJS needs somewhere to run    | A WebView for each message                                     |
| Output tokens     | OpenUI's README reports JSON formats at about twice its own language | Close to plain JSX                            | Most, since the model writes its own styles                    |
| Model reliability | Every calculation needs an expression language to learn              | Syntax models know                            | HTML they know, but no shared look                             |
| Our code          | Small, until expressions grow                                        | About 1,600 lines without tests               | Small                                                          |

We chose the second. The first cannot express a loan formula without becoming a language of its own. The third is what artifacts are for.

Only the second approach was built and measured. The other two columns come from reading code and documentation.

### How a block runs

`packages/message-ui` has no React or DOM code.

- `scan.ts` tracks open tags and brackets and lists the places where the source can be cut. `compile.ts` closes what is open, parses with acorn and acorn-jsx, and turns JSX into function calls. While streaming it falls back to an earlier cut until one parses.
- `session.ts` runs the program in QuickJS, the same engine as `run_script`. Every session has its own WebAssembly memory. The limits are 64 MB, 250 ms for each update or event, and a 512 KB stack.
- `runtime.ts` is the small hook runtime inside QuickJS. State belongs to the hook's position, so it survives a longer version of the same program.
- `elements.ts` checks the tree outside the sandbox. It keeps known elements and props and drops everything else.

The renderer runs sessions in one worker, keeps eight open, and saves each block's state after every answer. State is lost when the app reloads.

QuickJS does not check its time limit inside some built-in functions, so a call such as `indexOf` on a huge array-like object can run for hours. The renderer therefore sends the worker one request at a time and waits at most 3.3 seconds for the answer. After that it ends the worker, closes the block that was running and shows its source. The other blocks continue in a new worker from their saved state. A crashed worker is handled the same way. A closed block does not run again until the app reloads.

### Size limits

Each element, table cell, chart point and 20 characters of text adds to a block's size, weighted by how much it costs to draw. A block over 6,000, or blocks over 12,000 in one message, show their source instead. The check runs before React sees the tree. A click that would pass a limit is undone, and the block stays as it was.

React draws the tree and does the diffing, so there is no reconciler of our own.

### Libraries we did not use

- **json-render and A2UI.** Both are maintained and have React Native renderers. Both use JSON trees, and local calculations need their own functions.
- **OpenUI Lang.** Compact, but models have to learn it, and we found no React Native renderer.
- **remote-dom.** It sends DOM changes between a sandbox and a host. React already diffs our tree.

### Trust boundary

The program sees `reply`, number and date formatting, and nothing else from the host. There is no network, timer, page, file or token.

- Media follows one source rule, described below. The program never receives file contents or learns whether a file exists.
- `reply` throws unless the clicked button's own handler is running, works once per click, and still needs Send. The message would otherwise count as the user's own words.
- The confirmation shows exactly what is sent. `replyText.ts` removes invisible, control and direction-changing characters and shortens long blank runs, and keeps emoji, joined scripts and Chinese or Japanese character variants.
- Send works only after it has stayed in place for 700 ms and the end of the message has been on screen. It ignores the second half of a double-click and a held Enter or Space, because a block can move Send under the pointer. The transcript stops following new text while a confirmation is open, so a long answer does not keep moving Send.
- `session.test.ts` attempts each escape.

### Media

`video`, `audio` and `image` share one rule. `source.ts` checks the text of a source outside the sandbox, and `MediaSources.ts` checks the file on the machine that runs the thread.

| Source                                | Image      | Video, audio | Poster | Captions |
| ------------------------------------- | ---------- | ------------ | ------ | -------- |
| File in the thread's workspace        | Yes        | Yes          | Yes    | `.vtt`   |
| File in the thread's own scratch      | Yes        | Yes          | Yes    | `.vtt`   |
| `artifact:<id>/<path>`                | Yes        | Yes          | Yes    | `.vtt`   |
| Inline PNG, JPEG, WebP or GIF data    | Yes        | No           | Yes    | No       |
| `https` URL written out in the source | On a click | On a click   | No     | No       |
| Anything else                         | No         | No           | No     | No       |

With the setting off, the machine that runs the thread refuses every media request, and the desktop app refuses media from the web. A thread on another machine can have the setting on while this computer has it off. The card then asks for the setting instead of offering Load.

For a file, the host resolves symlinks on both the folder and the target, and refuses a target outside the folder. It also refuses the scratch folder's private parts, another thread's scratch even through a link, and a file whose real extension does not fit the element. It repeats the check on every request, reads from the file it opened and checked, and answers byte ranges, so seeking works. Once a worktree is removed, its files count as missing. A thread on another machine and the web app go through `media.read`, which stops at 6 MB, and a larger file says so.

Media from the web stays blocked until the user clicks Load, and the card names the host first. The URL must equal a string in the agent's source, so a URL built from typed text never loads. The request goes through the main process:

- It allows `https` on the default port and sends no cookies or referrer.
- It checks the address after DNS lookup and refuses private, local and reserved ranges, which also covers DNS rebinding.
- It checks each of up to three redirects the same way, and accepts only image, video and audio types.

One gap remains. Code can choose between several written URLs based on what the user typed, so each click can tell a server which one was chosen. The web app cannot make these checks, so it does not load web media.

The player uses the native `video` and `audio` elements with HinaCode's buttons and sliders. It loads metadata only, never starts by itself, and stops any other player when it starts. The carousel uses CSS scroll snap and holds any element. Slides out of view are inert, and their media pauses.

A block keeps the same React component when streaming ends, so the slide and playback position survive.

### How agents send it

As text in the reply, because every provider streams text and we already store it. An MCP tool call would arrive whole from most providers and be separate from the sentence it belongs to. The guide in `guide.ts` is about 2,900 characters and joins the agent instructions only while the setting is on.

A client that cannot run the block shows a note or the code. The guide tells agents to put the answer in Markdown outside the block.

### What a plugin would add

A plugin would add elements, never code in the app's page:

```ts
interface UiContribution {
  readonly name: string
  readonly guide: string
  readonly props: Schema.Struct.Fields
  readonly source: string
}
```

`source` is a component written in the same language, run in the same sandbox and built from the built-in elements. A plugin therefore works on every client that can run replies and gains no access. This is a proposal and is not built.

## Phone

Hermes has no WebAssembly, so the phone needs one of these before it can run blocks:

1. One hidden WebView that holds the worker for every message. It works offline. We prefer this one.
2. Sessions on the machine that runs the thread. The phone needs no engine, but every slider step crosses the network.

Both need a React Native version of the thirteen elements. Media also needs `expo-video`, `expo-audio` and a paging list, and the phone has to fetch files through `media.read` or a new call that returns parts of a file, since 6 MB is short for video. Until then, with the setting on, the phone shows a short note where the block would be. With it off, the phone shows the source as before. The guide asks agents to put the answer in Markdown, so the reply still makes sense.

## Out of scope

- Plugin packaging, MCP connections and install across machines.
- Calling tools from a block.
- Saving state across an app reload.
- Maps, tabs, dialogs and custom drawing.

## Verification

- `packages/message-ui/src/*.test.ts` covers every prefix of two streamed programs, state, limits and escapes, including 13 forbidden sources on each media property.
- `MediaSources.integration.test.ts` tries traversal, symlinks, private scratch folders and another thread's scratch. `remoteMedia.test.ts` covers private addresses and redirects.
- The component tests run eight examples in Chromium at 640 px light and 320 px dark with axe, and play, seek and swipe.
- `interactive-replies.feature` moves a slider mid-stream, then plays, seeks and picks a take in the built app.
- `pnpm eval:message-ui --models <a>,<b> --judge` runs the evals. It calls the signed-in CLIs and writes to `--out`. It reuses a saved reply only for the same guide, prompt and model. `scripts/message-ui-evals/results.md` summarizes the pilot and round 2.

Round 2 ran 14 prompts once on each of two models after the guide changed. Both chose the right format every time. In the pilot, both had asked for form details in prose in three prompts.
