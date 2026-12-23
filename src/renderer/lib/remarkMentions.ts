import { MENTION, parseMention } from "../../shared/mentions.ts"

interface MdastNode {
  type: string
  value?: string
  children?: Array<MdastNode>
  data?: { hName: string; hProperties: Record<string, string> }
}

const SKIPPED = new Set(["link", "linkReference", "definition"])

const mentionNode = (token: string): MdastNode => ({
  type: "mention",
  data: { hName: "span", hProperties: { dataMention: token } },
  children: [{ type: "text", value: token }],
})

const mentionNodes = (text: string): Array<MdastNode> => {
  const nodes: Array<MdastNode> = []
  let end = 0
  for (const match of text.matchAll(MENTION)) {
    if (match.index > end) nodes.push({ type: "text", value: text.slice(end, match.index) })
    nodes.push(mentionNode(match[0]))
    end = match.index + match[0].length
  }
  if (end < text.length) nodes.push({ type: "text", value: text.slice(end) })
  return nodes
}

const linkMentions = (node: MdastNode) => {
  if (!node.children || SKIPPED.has(node.type)) return
  node.children = node.children.flatMap((child): Array<MdastNode> => {
    const token = child.value?.trim() ?? ""
    if (child.type === "inlineCode" && parseMention(token) !== null) return [mentionNode(token)]
    if (child.type !== "text") {
      linkMentions(child)
      return [child]
    }
    const nodes = mentionNodes(child.value ?? "")
    return nodes.some((node) => node.type === "mention") ? nodes : [child]
  })
}

export const remarkMentions = () => (tree: MdastNode) => linkMentions(tree)
