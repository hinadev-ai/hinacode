import { defineRule, type ESTree } from "@oxlint/plugins"

const SPARKLING_IMPORT = /Sparkl/
const SPARKLING_ICON_KEY = /^Ri.*Sparkl|^Sparkl(?:e|es|ing)(?:Fill|Line|Icon)?$/

const isReactIcons = (source: string) => source === "react-icons" || source.startsWith("react-icons/")

const nameOf = (node: ESTree.Node) =>
  node.type === "Identifier" ? node.name : node.type === "Literal" ? String(node.value) : ""

export const allergicToSparklingIcon = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow sparkling icons from react-icons and icon maps." },
    messages: { sparkling: "`{{name}}` is a sparkling icon. Pick one that shows what the thing is or does." },
  },
  create(context) {
    const check = (names: ReadonlyArray<ESTree.Node>, pattern: RegExp) => {
      for (const name of names)
        if (pattern.test(nameOf(name)))
          context.report({ node: name, messageId: "sparkling", data: { name: nameOf(name) } })
    }
    return {
      ImportDeclaration(declaration) {
        if (!isReactIcons(String(declaration.source.value))) return
        check(
          declaration.specifiers.flatMap((specifier) =>
            specifier.type === "ImportSpecifier" ? [specifier.imported] : [],
          ),
          SPARKLING_IMPORT,
        )
      },
      ExportNamedDeclaration(declaration) {
        if (declaration.source && isReactIcons(String(declaration.source.value)))
          check(
            declaration.specifiers.map((specifier) => specifier.local),
            SPARKLING_IMPORT,
          )
      },
      Property(property) {
        if (!property.computed) check([property.key], SPARKLING_ICON_KEY)
      },
    }
  },
})
