import { definePlugin } from "@oxlint/plugins"
import { noAsyncOnClick } from "./noAsyncOnClick.ts"
import { noComments } from "./noComments.ts"
import { noHardcodedCopy } from "./noHardcodedCopy.ts"
import { allergicToSparklingIcon } from "./allergicToSparklingIcon.ts"
import { mergeClassNameProp } from "./mergeClassNameProp.ts"
import { noJsonStringifyInRender } from "./noJsonStringifyInRender.ts"
import { noLayoutReadInSnapshot } from "./noLayoutReadInSnapshot.ts"
import { noManualMemo } from "./noManualMemo.ts"
import { noPromiseStateInEffect } from "./noPromiseStateInEffect.ts"
import { noRenderSetState } from "./noRenderSetState.ts"
import { noResponsivePaddingOnScroller } from "./noResponsivePaddingOnScroller.ts"
import { noSyncFsInService } from "./noSyncFsInService.ts"
import { noSyncZustandPersist } from "./noSyncZustandPersist.ts"
import { noViewportBreakpoint } from "./noViewportBreakpoint.ts"
import { noWallClockInTest } from "./noWallClockInTest.ts"
import { preferStartTransition } from "./preferStartTransition.ts"
import { stableScrollbarGutter } from "./stableScrollbarGutter.ts"

export default definePlugin({
  meta: { name: "hinacode" },
  rules: {
    "no-async-on-click": noAsyncOnClick,
    "no-comments": noComments,
    "no-hardcoded-copy": noHardcodedCopy,
    "allergic-to-sparkling-icon": allergicToSparklingIcon,
    "merge-classname-prop": mergeClassNameProp,
    "no-json-stringify-in-render": noJsonStringifyInRender,
    "no-layout-read-in-snapshot": noLayoutReadInSnapshot,
    "no-manual-memo": noManualMemo,
    "no-promise-state-in-effect": noPromiseStateInEffect,
    "no-render-set-state": noRenderSetState,
    "no-responsive-padding-on-scroller": noResponsivePaddingOnScroller,
    "no-sync-fs-in-service": noSyncFsInService,
    "no-sync-zustand-persist": noSyncZustandPersist,
    "no-viewport-breakpoint": noViewportBreakpoint,
    "no-wall-clock-in-test": noWallClockInTest,
    "prefer-start-transition": preferStartTransition,
    "stable-scrollbar-gutter": stableScrollbarGutter,
  },
})
