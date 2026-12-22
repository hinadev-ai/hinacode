/// <reference types="node" />
import { globSync, readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"
import { expect, it } from "vitest"

const sourceRoot = join(import.meta.dirname, "..")

const webFiles = globSync("**/*.web.{ts,tsx}", { cwd: sourceRoot })

const valueExports = (file: string) => {
  const source = ts.createSourceFile(file, readFileSync(join(sourceRoot, file), "utf8"), ts.ScriptTarget.Latest)
  const names = new Set<string>()
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.exportClause !== undefined) {
      if (ts.isNamedExports(statement.exportClause))
        for (const element of statement.exportClause.elements) if (!element.isTypeOnly) names.add(element.name.text)
      continue
    }
    if (ts.isExportAssignment(statement)) {
      names.add("default")
      continue
    }
    const exported = ts.canHaveModifiers(statement)
      ? ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      : false
    if (!exported) continue
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
    } else if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      names.add(statement.name.text)
    }
  }
  return names
}

it.each(webFiles)("%s exports every value its native file does", (webFile) => {
  const nativeFile = webFile.replace(/\.web\.(tsx?)$/, ".$1")
  const web = valueExports(webFile)
  const missing = [...valueExports(nativeFile)].filter((name) => !web.has(name))
  expect(missing, `Metro loads ${webFile} on web, but TypeScript checks imports against ${nativeFile}`).toEqual([])
})
