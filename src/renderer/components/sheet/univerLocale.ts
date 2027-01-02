import { LocaleType } from "@univerjs/presets"
import { getLocale } from "../../paraglide/runtime.js"

const loaders = {
  en: () => import("@univerjs/preset-sheets-core/locales/en-US"),
  ja: () => import("@univerjs/preset-sheets-core/locales/ja-JP"),
  "zh-CN": () => import("@univerjs/preset-sheets-core/locales/zh-CN"),
  "zh-TW": () => import("@univerjs/preset-sheets-core/locales/zh-TW"),
}

const types = {
  en: LocaleType.EN_US,
  ja: LocaleType.JA_JP,
  "zh-CN": LocaleType.ZH_CN,
  "zh-TW": LocaleType.ZH_TW,
}

const locale = getLocale()

export const univerLocale = loaders[locale]().then(({ default: messages }) => ({ type: types[locale], messages }))
