# Contrast redesign

Date: 2026-12-31

## Problem

The page, sidebar and side panel were almost one tone. Borders were drawn at 70% of colors that were already faint, so cards and fields had no visible edge. A selected row was a slightly darker tint, and a running row faded to 60%, which put its title at 2.52:1. Tabs showed status by color alone. The terminal ignored the app's ANSI colors and painted a palette made for black backgrounds.

## Rules

- **Three text levels.** `foreground` is at least 7:1 and `muted-foreground` at least 4.5:1 on every surface. The third level is weight, not a fainter color. Do not put an opacity on a text color.
- **Edges.** `border` separates areas and stays quiet, at 1.3:1 or more. `input` marks something you can type in or press, at 3:1 or more. Both derive from the palette's foreground, so a palette does not set them.
- **Rows.** Hover is a 6% tint and selection a 13% tint. A selected row also gets the `selected-bar` utility, so selection never depends on the tint.
- **Status.** Every status has its own icon shape and a text label. Color is extra.
- **Terminal.** `terminalColors.ts` hands the `--term-color-*` values to the terminal core at start and on every theme change. The core otherwise resolves ANSI colors from its own palette. Faint text uses `muted-foreground`, as command output in a transcript does. `terminalCells.ts` adjusts each cell before it is drawn: text on one of the 16 colors moves in lightness until it reaches 7:1, or ends at black or white, and plain black uses the text color. Colors a program sets as RGB stay as they are, as do block and powerline glyphs. When a program sets its own text or page color, plain black stays black. Labels in transcript output use `contrast-color()`.

- **Code.** `codeThemes.ts` moves the lightness of each syntax color until it reaches 7:1 on the page, and keeps its hue. That leaves 4.5:1 on code blocks, changed lines and changed words. A new theme needs one `registerReadable` line, not a color list.

## Themes

Hina Light and Hina Dark changed most. Hina Dark's page is darker and its sidebar darker still. Ported themes keep their page color and hues; only the lightness of text, status and focus colors moved, and only where a pair failed. There are no user-made themes. The contrast slider still works, and text stays at 4.5:1 or more at both ends.

The web app shares these styles. The phone app has its own palette and did not change.

## Checks

- `appearance.component.test.tsx` measures the token pairs in every built-in theme.
- `terminalScreens.component.test.tsx` checks the painted terminal colors.
- `node scripts/ui-states/capture.ts <label> '^(main|settings)-' --check` runs axe on the rendered screens.

This replaces the ratios, the Resting tier and the named-theme exceptions in `2026-10-14-contrast-hierarchy.md` and `2026-10-15-contrast-setting.md`, and the desktop token values in `2026-11-03-hina-default-theme.md`.
