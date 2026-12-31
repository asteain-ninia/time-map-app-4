// 製品コードのファイルが、実行時に互いを読み込み合わないこと。
//
// 互いを読み込み合うと、読み込みの順によって、まだ値の入っていない定数や関数を使うことがある。
// 型だけの import は実行時に消えるので数えない。見るのは、ファイルの先頭の import と
// `export … from` だけ。
import { posix, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { readSourceText } from './read-source-text';
import { sourceFiles } from './source-files';

const root = resolve(import.meta.dirname, '../..');

/** 名前を 1 つ以上並べ、その全部に `type` を付けた import・export か。 */
const allTypeOnly = (names: ts.NamedImportBindings | ts.NamedExportBindings | undefined): boolean =>
  names !== undefined && (ts.isNamedImports(names) || ts.isNamedExports(names)) &&
  names.elements.length > 0 && names.elements.every((element) => element.isTypeOnly);

/** `text` が実行時に読み込む相対パス。 */
function runtimeImports(file: string, text: string): string[] {
  const specifiers: string[] = [];
  for (const node of ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false).statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause !== undefined && (clause.isTypeOnly || (clause.name === undefined && allTypeOnly(clause.namedBindings)))) continue;
    } else if (!ts.isExportDeclaration(node) || node.isTypeOnly || allTypeOnly(node.exportClause)) continue;
    const specifier = node.moduleSpecifier;
    if (specifier !== undefined && ts.isStringLiteral(specifier) && specifier.text.startsWith('.')) specifiers.push(specifier.text);
  }
  return specifiers;
}

/** 互いに届くファイルの群（2 つ以上のもの）を、Tarjan の方法で取り出す。 */
function cycles(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];
  const visit = (file: string): void => {
    index.set(file, index.size);
    low.set(file, index.get(file)!);
    stack.push(file);
    onStack.add(file);
    for (const next of graph.get(file) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file)!, low.get(next)!));
      } else if (onStack.has(next)) low.set(file, Math.min(low.get(file)!, index.get(next)!));
    }
    if (low.get(file) !== index.get(file)) return;
    const group = stack.splice(stack.lastIndexOf(file));
    for (const member of group) onStack.delete(member);
    if (group.length > 1) groups.push(group.sort());
  };
  for (const file of graph.keys()) if (!index.has(file)) visit(file);
  return groups;
}

it('src の製品コードに、実行時の読み込みの循環が無い', () => {
  const files = sourceFiles(resolve(root, 'src'))
    .map((path) => posix.relative(root.replaceAll('\\', '/'), path.replaceAll('\\', '/')))
    .filter((file) => !/\.test\.tsx?$/.test(file));
  const known = new Set(files);
  const graph = new Map(files.map((file) => [file, runtimeImports(file, readSourceText(resolve(root, file))).flatMap((specifier) => {
    const base = posix.join(posix.dirname(file), specifier);
    const target = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((ending) => base + ending).find((path) => known.has(path));
    return target === undefined ? [] : [target];
  })] as const));
  expect(files.length).toBeGreaterThan(500);
  expect(cycles(graph)).toEqual([]);
});
