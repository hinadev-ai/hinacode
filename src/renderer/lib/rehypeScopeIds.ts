interface HastNode {
  type: string
  properties?: Record<string, unknown>
  children?: Array<HastNode>
}

const idProperties = ["id", "name"]
const idListProperties = ["ariaDescribedBy", "ariaLabelledBy"]

const scope = (node: HastNode, prefix: string) => {
  const properties = node.properties
  if (properties) {
    for (const key of idProperties) {
      const value = properties[key]
      if (typeof value === "string") properties[key] = prefix + value
    }
    for (const key of idListProperties) {
      const value = properties[key]
      if (Array.isArray(value)) properties[key] = value.map((id) => prefix + String(id))
    }
    const href = properties["href"]
    if (typeof href === "string" && href.length > 1 && href.startsWith("#"))
      properties["href"] = `#${prefix}${href.slice(1)}`
  }
  for (const child of node.children ?? []) scope(child, prefix)
}

export const rehypeScopeIds = (prefix: string) => () => (tree: HastNode) => scope(tree, prefix)
