import { create } from "zustand"
import type { BannerNotice } from "@/components/banner"

interface BannerState {
  readonly notice: BannerNotice | null
  readonly show: (notice: Omit<BannerNotice, "id">) => void
  readonly dismiss: () => void
}

let shown = 0

export const useBanner = create<BannerState>()((set) => ({
  notice: null,
  show: (notice) => {
    shown += 1
    set({ notice: { ...notice, id: shown } })
  },
  dismiss: () => set({ notice: null }),
}))
