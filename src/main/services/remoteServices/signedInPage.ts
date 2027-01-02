import { localeOf, type PageLocale } from "../../apps/approvalPage.ts"
import type { RedirectAnswer } from "./redirectListener.ts"

const COPY: Readonly<Record<PageLocale, { readonly done: string; readonly failed: string }>> = {
  en: {
    done: "Sign-in received. You can close this tab and return to HinaCode.",
    failed: "Sign-in did not finish. Close this tab and try again in HinaCode.",
  },
  "zh-TW": {
    done: "已收到登入結果。你可以關閉這個分頁，回到 HinaCode。",
    failed: "登入未完成。請關閉這個分頁，在 HinaCode 重試。",
  },
  ja: {
    done: "サインインを受け取りました。このタブを閉じて HinaCode に戻ってください。",
    failed: "サインインは完了しませんでした。このタブを閉じて、HinaCode でもう一度お試しください。",
  },
}

export const signedInPage = (outcome: "done" | "failed", acceptLanguage: string | undefined): RedirectAnswer => {
  const locale = localeOf(acceptLanguage)
  return {
    status: outcome === "done" ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
    body: `<!doctype html><html lang="${locale}"><meta charset="utf-8"><title>HinaCode</title><p>${COPY[locale][outcome]}</p></html>`,
  }
}
