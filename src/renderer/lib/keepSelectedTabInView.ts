export const keepSelectedTabInView = (list: HTMLElement | null) => {
  if (!list) return
  const observer = new ResizeObserver(() =>
    list
      .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" }),
  )
  observer.observe(list)
  return () => observer.disconnect()
}
