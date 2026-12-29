import { create } from "zustand"

export const projectSorts = ["activity", "name"] as const
export type ProjectSort = (typeof projectSorts)[number]

const SORT_KEY = "hinacode.projectsSort"

interface ProjectsPageState {
  readonly sort: ProjectSort
  readonly setSort: (sort: ProjectSort) => void
}

export const useProjectsPage = create<ProjectsPageState>()((set) => ({
  sort: projectSorts.find((sort) => sort === localStorage.getItem(SORT_KEY)) ?? "activity",
  setSort: (sort) => {
    localStorage.setItem(SORT_KEY, sort)
    set({ sort })
  },
}))
