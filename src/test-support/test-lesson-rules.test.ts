// テストの書き方の教訓を、ソースの走査で止める（開発ガイド §1.6）。
//
//   - §5.64 要素を探す言葉に日本語を直書きしない
//   - §5.39 オブジェクトリテラルをドメイン型へキャストしない
//   - §5.65 見た目のベースラインの置き場と名前が変わっていない
//   - §5.44 輪の包含を先頭の頂点 1 点で判定しない
//   - §5.44 その年の上位領域は effectiveParentId で読む（B191。画面と描画で生の parentId を読むファイルの一覧）
//   - §5.107 同じ点かを問う比べは samePointAcrossSeam を使う（B352。畳まない比べを呼ぶファイルの一覧）
//   - §5.114 その年に存在する地物は記録から読み取る（問 2。記録の区間を答える関数・resolveAt を呼ぶファイルの一覧）
//
// 設定値と対象の一覧は `scripts/test-lesson-rules.mjs` の 1 か所にある。§5.64 と §5.39 は
// 既存の違反が多いので、件数をそこの上限と比べる。

import { existsSync, readdirSync } from 'node:fs';
import { dirname, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { readSourceText } from './read-source-text';
import {
  CAST_NOTE,
  FIRST_VERTEX_PROBE_NOTE,
  NEW_HISTORY_ANCHOR,
  NEW_HISTORY_ANCHOR_FILES,
  PAST_EDIT_WRITE,
  PAST_EDIT_WRITE_FILES,
  POINT_CONTAINMENT_PREDICATES,
  RAW_PARENT_ID_READ_FILES,
  RAW_RESOLVE_AT_FILES,
  RAW_RESOLVE_AT_WRAPPERS,
  RECORD_PRESENCE_READ_FILES,
  RECORD_PRESENCE_READS,
  SCAN_FIXTURE_FILE_PATTERN,
  SCAN_TEST_FILE_PATTERN,
  SECONDARY_MARK_FIELD,
  SECONDARY_MARK_SETTER,
  SECONDARY_MARK_WRITE_FILES,
  SNAPSHOT_FILES,
  SNAPSHOT_PATH_TEMPLATE,
  TEXT_LOCK_NOTE,
  TEXT_QUERY_NAME_PATTERN,
  UNFOLDED_COORDINATE_COMPARE_FILES,
  UNFOLDED_COORDINATE_COMPARES,
  VERTEX_DELETE_BINDING_WIRING,
  VIOLATION_LIMITS,
} from '../../scripts/test-lesson-rules.mjs';
import { UI_TEXT_CHAR_CLASS } from '../../scripts/ui-text-rule.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const JA = new RegExp(`[${UI_TEXT_CHAR_CLASS}]`, 'u');

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function parseSource(file: string, text: string): ts.SourceFile {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
}

/** その行のすぐ上に、理由のある注記があるか。 */
function hasNoteAbove(lines: readonly string[], line: number, note: string): boolean {
  const above = lines[line - 1]?.trim() ?? '';
  if (!above.startsWith('//')) return false;
  const at = above.indexOf(note);
  return at >= 0 && above.slice(at + note.length).trim().length > 0;
}

function literalText(node: ts.Node): string {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ');
  }
  if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) return node.getText();
  return '';
}

/** `getByRole` なら `name` の値、ほかは第 1 引数が、画面の言葉を当てる部分。 */
function queriedText(call: ts.CallExpression, by: string): ts.Node | undefined {
  if (by !== 'Role') return call.arguments[0];
  const options = call.arguments[1];
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return undefined;
  for (const p of options.properties) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === 'name') return p.initializer;
  }
  return undefined;
}

/** §5.64: 要素を探す言葉の日本語の直書き。 */
function findTextQueryLiterals(file: string, text: string): Finding[] {
  const sf = parseSource(file, text);
  const lines = text.split('\n');
  const out: Finding[] = [];
  const report = (target: ts.Node, anchor: ts.Node): void => {
    if (!JA.test(literalText(target))) return;
    const line = lineOf(sf, target);
    if (hasNoteAbove(lines, line, TEXT_LOCK_NOTE)) return;
    if (hasNoteAbove(lines, lineOf(sf, anchor), TEXT_LOCK_NOTE)) return;
    out.push({ file, line: line + 1, text: target.getText(sf) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : '';
      const by = TEXT_QUERY_NAME_PATTERN.exec(name)?.[1];
      if (by !== undefined) {
        const target = queriedText(node, by);
        if (target !== undefined) report(target, node);
      }
      if (name === 'locator' && node.arguments[0] !== undefined) report(node.arguments[0], node);
    }
    if (ts.isPropertyAssignment(node) && node.name.getText() === 'hasText') {
      report(node.initializer, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function unwrapParens(node: ts.Expression): ts.Expression {
  let e = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/** 読み込んだ名前 → 読み込み元（型の名前がドメインのものかを引くため）。 */
function importedNames(sf: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || st.importClause === undefined) continue;
    if (!ts.isStringLiteral(st.moduleSpecifier)) continue;
    const from = st.moduleSpecifier.text;
    const bindings = st.importClause.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) out.set(el.name.text, from);
    }
  }
  return out;
}

function isDomainModule(file: string, from: string): boolean {
  if (from.startsWith('@/domain')) return true;
  if (!from.startsWith('.')) return false;
  const target = resolve(repoRoot, dirname(file), from).replace(/\\/g, '/');
  return target.startsWith(`${repoRoot.replace(/\\/g, '/')}/src/domain`);
}

/** §5.39: `{...} as Vertex` と `{...} as unknown as Vertex`。 */
function findDomainLiteralCasts(file: string, text: string): Finding[] {
  const sf = parseSource(file, text);
  const lines = text.split('\n');
  const imports = importedNames(sf);
  const out: Finding[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node) && ts.isTypeReferenceNode(node.type)) {
      const typeName = node.type.typeName;
      const from = ts.isIdentifier(typeName) ? imports.get(typeName.text) : undefined;
      let inner = unwrapParens(node.expression);
      if (ts.isAsExpression(inner) && inner.type.kind === ts.SyntaxKind.UnknownKeyword) {
        inner = unwrapParens(inner.expression);
      }
      if (
        from !== undefined &&
        isDomainModule(file, from) &&
        ts.isObjectLiteralExpression(inner) &&
        !hasNoteAbove(lines, lineOf(sf, node), CAST_NOTE)
      ) {
        out.push({ file, line: lineOf(sf, node) + 1, text: typeName.getText(sf) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** 括弧・`!`・`as` を外した式。 */
function unwrapCast(node: ts.Expression): ts.Expression {
  let e = unwrapParens(node);
  while (ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = unwrapParens(e.expression);
  return e;
}

/** `x[0]`／`x[0]!`／`x.at(0)` か。 */
function isFirstElement(node: ts.Expression): boolean {
  const e = unwrapCast(node);
  if (ts.isElementAccessExpression(e)) {
    return ts.isNumericLiteral(e.argumentExpression) && e.argumentExpression.text === '0';
  }
  return (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    e.expression.name.text === 'at' &&
    e.arguments.length === 1 &&
    e.arguments[0]!.getText() === '0'
  );
}

/**
 * §5.44: 点の包含の述語に、配列の先頭の要素（またはそれを入れた変数）を渡している箇所。変数は同じ
 * 関数内の `const p = x[0]` を追跡する（B109 の写しがこの形だった）。
 */
function findFirstVertexProbes(file: string, text: string): Finding[] {
  const sf = parseSource(file, text);
  const lines = text.split('\n');
  const out: Finding[] = [];
  const firstElementVars = (fn: ts.Node): ReadonlySet<string> => {
    const names = new Set<string>();
    const walk = (n: ts.Node): void => {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer !== undefined &&
        isFirstElement(n.initializer)
      ) {
        names.add(n.name.text);
      }
      ts.forEachChild(n, walk);
    };
    walk(fn);
    return names;
  };
  const visit = (node: ts.Node, vars: ReadonlySet<string>): void => {
    const scope = ts.isFunctionLike(node) ? firstElementVars(node) : vars;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      POINT_CONTAINMENT_PREDICATES.includes(node.expression.text)
    ) {
      const arg = node.arguments[0];
      const first = arg === undefined ? undefined : unwrapCast(arg);
      const probing =
        first !== undefined &&
        (isFirstElement(first) || (ts.isIdentifier(first) && scope.has(first.text)));
      if (probing && !hasNoteAbove(lines, lineOf(sf, node), FIRST_VERTEX_PROBE_NOTE)) {
        out.push({ file, line: lineOf(sf, node) + 1, text: node.getText(sf).slice(0, 60) });
      }
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  };
  visit(sf, new Set());
  return out;
}

function trackedFiles(): readonly string[] {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'e2e'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  })
    .split('\n')
    .map((f) => f.trim())
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    .filter((f) => existsSync(resolve(repoRoot, f)));
}

function scan(
  pick: (file: string) => boolean,
  find: (file: string, text: string) => Finding[],
): readonly Finding[] {
  return trackedFiles()
    .filter(pick)
    .flatMap((f) => find(f, readSourceText(resolve(repoRoot, f))));
}

function limitMessage(what: string, limitName: string, limit: number, found: readonly Finding[]): string {
  const list = found.map((f) => `${f.file}:${String(f.line)} ${f.text}`).join('\n');
  return found.length > limit
    ? `${what}が増えた（上限 ${String(limit)}、いま ${String(found.length)}）。新しく足した所を直す。一覧:\n${list}`
    : `${what}が減った（上限 ${String(limit)}、いま ${String(found.length)}）。scripts/test-lesson-rules.mjs の ${limitName} を ${String(found.length)} に下げる`;
}

describe('§5.64 要素を探す言葉の日本語の直書き', () => {
  const finds = (text: string): number => findTextQueryLiterals('e2e/x.spec.ts', text).length;

  it('走査の道具が直書きを拾い、文言表の参照と注記つきの例外を通す', () => {
    expect(finds(`page.getByRole('button', { name: '消す' });`)).toBe(1);
    expect(finds(`screen.getByText(/消す/);`)).toBe(1);
    expect(finds('within(a).findAllByLabelText(`消す${n}`);')).toBe(1);
    expect(finds(`page.locator('button', { hasText: '消す' });`)).toBe(1);
    expect(finds(`page.locator('text=消す');`)).toBe(1);
    expect(finds(`page.getByRole('button', { name: STRINGS.remove });`)).toBe(0);
    expect(finds(`page.getByRole('button');`)).toBe(0);
    expect(finds(`page.getByTestId('消す');`)).toBe(0);
    expect(finds(`// ${TEXT_LOCK_NOTE} 設計書の言葉\npage.getByText('消す');`)).toBe(0);
    // 理由の無い注記は例外にならない。
    expect(finds(`// ${TEXT_LOCK_NOTE}\npage.getByText('消す');`)).toBe(1);
  });

  it(
    '既存の件数を超えない（§5.64）',
    () => {
      const found = scan((f) => SCAN_TEST_FILE_PATTERN.test(f), findTextQueryLiterals);
      const limit = VIOLATION_LIMITS.textQueryLiterals;
      expect(
        found.length,
        limitMessage('要素を探す言葉の日本語の直書き', 'textQueryLiterals', limit, found),
      ).toBe(limit);
    },
    60_000,
  );
});

describe('§5.39 オブジェクトリテラルのドメイン型へのキャスト', () => {
  const finds = (body: string): number =>
    findDomainLiteralCasts('src/domain/x.test.ts', `import type { Vertex } from './vertex';\n${body}`).length;

  it('走査の道具がキャストを拾い、ドメイン以外の型と注記つきの例外を通す', () => {
    expect(finds(`const a = { id: 1 } as Vertex;`)).toBe(1);
    expect(finds(`const a = { id: 1 } as unknown as Vertex;`)).toBe(1);
    expect(finds(`const a = ({ id: 1 }) as Vertex;`)).toBe(1);
    expect(finds(`const a = createVertex() as Vertex;`)).toBe(0);
    expect(finds(`const a = { id: 1 } as const;`)).toBe(0);
    expect(finds(`const a = { id: 1 } as LocalThing;`)).toBe(0);
    expect(finds(`const a: Vertex = { id: 1 };`)).toBe(0);
    expect(finds(`// ${CAST_NOTE} 壊れた入力を断るか見る\nconst a = { id: 1 } as Vertex;`)).toBe(0);
    // 読み込み元がドメインの外なら対象外。
    expect(
      findDomainLiteralCasts('src/ui/x.test.ts', `import type { P } from './p';\nconst a = { id: 1 } as P;`),
    ).toEqual([]);
  });

  it(
    '既存の件数を超えない（§5.39）',
    () => {
      const found = scan(
        (f) => SCAN_TEST_FILE_PATTERN.test(f) || SCAN_FIXTURE_FILE_PATTERN.test(f),
        findDomainLiteralCasts,
      );
      const limit = VIOLATION_LIMITS.domainLiteralCasts;
      expect(
        found.length,
        limitMessage('リテラルのドメイン型へのキャスト', 'domainLiteralCasts', limit, found),
      ).toBe(limit);
    },
    60_000,
  );
});

describe('§5.44 輪の包含を先頭の頂点 1 点で判定しない', () => {
  const finds = (body: string): number => findFirstVertexProbes('src/domain/x.ts', body).length;

  it('走査の道具が B109 の形を拾い、点そのものの判定と注記つきの例外を通す', () => {
    // B109 の写しの形そのまま。
    expect(
      finds(`function ringContains(outer, inner) {
        const probe = inner[0];
        if (probe === undefined) return false;
        return pointInPolygon(probe, [outer]) === POINT_LOCATION.Inside;
      }`),
    ).toBe(1);
    expect(finds(`const a = pointInPolygon(ring[0], poly);`)).toBe(1);
    expect(finds(`const a = pointInPolygon(ring[0]!, poly);`)).toBe(1);
    expect(finds(`const a = pointInPolygon(ring.at(0), poly);`)).toBe(1);
    expect(finds(`function f() { const p = rings[0]; return pointInPolygon(p as never, poly); }`)).toBe(1);
    expect(finds(`function f() { const p = rings[0]!; return pointInPolygon(p, poly); }`)).toBe(1);
    // 全部の頂点を回す・利用者の点を聞く形は通す。
    expect(finds(`for (const v of inner) pointInPolygon(v, poly);`)).toBe(0);
    expect(finds(`function f(p) { return pointInPolygon(p, poly); }`)).toBe(0);
    expect(finds(`function f(p) { const first = rings[0]; return pointInPolygon(p, first); }`)).toBe(0);
    expect(
      finds(`// ${FIRST_VERTEX_PROBE_NOTE} 互いに交わらないと分かっている輪の代表点\nconst a = pointInPolygon(ring[0], poly);`),
    ).toBe(0);
  });

  it(
    '本体のコードに無い',
    () => {
      const found = scan((f) => f.startsWith('src/') && !/\.test(-d)?\.tsx?$/.test(f), findFirstVertexProbes);
      expect(found.map((f) => `${f.file}:${String(f.line)} ${f.text}`)).toEqual([]);
    },
    60_000,
  );
});

/** `file` の中で `variable` を初期化している式が呼んでいる関数の名前（入れ子の呼び出しも含む）。 */
function calleesOfVariable(file: string, variable: string): readonly string[] {
  const sf = parseSource(file, readSourceText(resolve(repoRoot, file)));
  const names: string[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) names.push(node.expression.text);
    ts.forEachChild(node, collect);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === variable &&
      node.initializer !== undefined
    ) {
      collect(node.initializer);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

describe('A1 App の頂点の削除の束ね', () => {
  it('App の vertexDeleteBinding は createVertexDeleteBinding を呼び、別の束ねを直に呼ばない', () => {
    const { file, variable, factory, forbidden } = VERTEX_DELETE_BINDING_WIRING;
    const callees = calleesOfVariable(file, variable);
    expect(
      callees,
      `${file} の ${variable} は ${factory}（形を変える編集の束ね）で作る。別の束ねへ戻すと、凹みを埋める頂点の削除が後の年の面を覆う形を板で止めなくなる（検証の指摘 A1）`,
    ).toContain(factory);
    for (const name of forbidden) expect(callees, `${variable} が ${name} を直に呼んでいる`).not.toContain(name);
  });
});

describe('§5.65 見た目のベースラインの置き場', () => {
  it('snapshotPathTemplate の値が変わっていない', () => {
    const config = readSourceText(resolve(repoRoot, 'playwright.config.ts'));
    const values = [...config.matchAll(/^\s*snapshotPathTemplate:\s*'([^']*)'/gm)].map((m) => m[1]);
    expect(
      values,
      'playwright.config.ts の snapshotPathTemplate は既定の書式から {-projectName} だけを抜いた値で、全 project で 1 つ（開発ガイド §5.65）',
    ).toEqual([SNAPSHOT_PATH_TEMPLATE]);
  });

  it('e2e の下のベースラインの顔ぶれが想定どおり', () => {
    const e2eDir = resolve(repoRoot, 'e2e');
    const found: Record<string, string[]> = {};
    const walk = (dir: string, prefix: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rel = `${prefix}${entry.name}`;
        if (entry.name.endsWith('-snapshots')) {
          found[rel] = readdirSync(resolve(dir, entry.name)).sort();
        } else {
          walk(resolve(dir, entry.name), `${rel}/`);
        }
      }
    };
    walk(e2eDir, '');
    const expected = Object.fromEntries(
      Object.entries(SNAPSHOT_FILES).map(([dir, files]) => [dir, [...files].sort()]),
    );
    expect(
      found,
      'ベースラインの名前か置き場が変わった。増やしたのなら scripts/test-lesson-rules.mjs の SNAPSHOT_FILES に足す。「新しいベースラインが増えた」を成功と読まない（開発ガイド §5.65）',
    ).toEqual(expected);
  });

  it('リポジトリの直下・親・ドライブの直下に *.spec.ts-snapshots が生えていない', () => {
    const places = [repoRoot, resolve(repoRoot, '..'), parse(repoRoot).root];
    const stray = places.flatMap((dir) =>
      readdirSync(dir)
        .filter((name) => name.endsWith('.spec.ts-snapshots'))
        .map((name) => resolve(dir, name)),
    );
    expect(
      stray,
      'snapshotPathTemplate の先頭の {snapshotDir}/ を落とすと、ここへベースラインが書かれる（開発ガイド §5.65）',
    ).toEqual([]);
  });
});

// ---- §5.44 道具の「点を戻す」打鍵の受け口は、打鍵の表（tool-keys.ts）を引く（B147） ----

/** 打鍵の表を通さずに `isToolUndoKey` を直接呼んでいる所（表と受け口が食い違う元）。 */
function findDirectToolUndoKeyUse(file: string, text: string): Finding[] {
  if (/\/shell\/tool-(keys|undo-key)(\.test)?\.ts$/.test(file)) return [];
  const sf = parseSource(file, text);
  const out: Finding[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === 'isToolUndoKey') {
      out.push({ file, line: lineOf(sf, node) + 1, text: node.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('§5.44 道具の点を戻す打鍵は表を引く', () => {
  it('走査の道具が直接の呼び出しを拾う', () => {
    expect(findDirectToolUndoKeyUse('src/ui/add/X.tsx', `if (isToolUndoKey(e)) {}`)).toHaveLength(1);
    expect(findDirectToolUndoKeyUse('src/ui/add/X.tsx', `if (undoesToolPoint(DRAFTING_TOOL.Add, e)) {}`)).toHaveLength(0);
  });

  it('src/ui の本体は isToolUndoKey を直接呼ばない（tool-keys.ts の表を通す）', () => {
    const found = scan((f) => f.startsWith('src/ui/') && /\.tsx?$/.test(f), findDirectToolUndoKeyUse);
    expect(found.map((f) => `${f.file}:${String(f.line)}`)).toEqual([]);
  });

  it('点を戻す表の道具（追加・分ける・輪郭・穴あけ）の受け口が、それぞれ自分の名前で表を引く', () => {
    const controllers: Record<string, string> = {
      Add: 'src/ui/add/AddToolController.tsx',
      Knife: 'src/ui/knife/KnifeToolController.tsx',
      RingEdit: 'src/ui/ring-edit/RingEditToolController.tsx',
      Drill: 'src/ui/drill/DrillToolController.tsx',
    };
    for (const [tool, file] of Object.entries(controllers)) {
      const text = readSourceText(resolve(repoRoot, file));
      expect(text, file).toContain(`undoesToolPoint(DRAFTING_TOOL.${tool},`);
    }
  });
});

// ---- §5.44 その年の上位領域は effectiveParentId で読む（B191） ----

/**
 * 生の parentId の読み。`.parentId`・`?.parentId`（代入の左辺は除く）、`{ parentId }`・`{ 'parentId': p }` の
 * 分割宣言、`({ parentId: p } = f)` の分割代入、それと **値として書いた文字列 `'parentId'`**（`f['parentId']`、
 * `const key = 'parentId'` に続く `f[key]`、`'parentId' in f` など。添字の変数を追わずに、文字列の側で拾う）。
 * 記録へ写すときのキー（`{ parentId: x }` の左側）と、型の中の `'parentId'` は拾わない。
 */
function readsOfProperty(property: string, file: string, text: string): Finding[] {
  const sf = parseSource(file, text);
  const out: Finding[] = [];
  const isAssignmentOperator = (kind: ts.SyntaxKind): boolean =>
    kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
  const isAssignedTo = (node: ts.Node): boolean => {
    const parent = node.parent;
    return ts.isBinaryExpression(parent) && parent.left === node && isAssignmentOperator(parent.operatorToken.kind);
  };
  /** 分割代入の左辺の、入れ子を含むオブジェクトの形か（`({ a: { parentId } } = f)`・`for ({ parentId } of xs)`）。 */
  const isDestructuringTarget = (node: ts.ObjectLiteralExpression): boolean => {
    let child: ts.Node = node;
    let parent: ts.Node = node.parent;
    while (ts.isPropertyAssignment(parent) || ts.isObjectLiteralExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isParenthesizedExpression(parent)) {
      child = parent;
      parent = parent.parent;
    }
    if (ts.isBinaryExpression(parent)) return parent.left === child && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === child;
    return false;
  };
  const isWantedKey = (name: ts.Node | undefined): boolean => {
    if (name === undefined) return false;
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text === property;
    if (ts.isComputedPropertyName(name)) return ts.isStringLiteralLike(name.expression) && name.expression.text === property;
    return false;
  };
  /** 文字列の `property` が、分割のキー（別に拾う）・型の中の文字列でなく、値として書かれているか。 */
  const isValueString = (node: ts.StringLiteralLike): boolean => {
    const parent = node.parent;
    if (ts.isLiteralTypeNode(parent)) return false;
    if (ts.isComputedPropertyName(parent)) return false; // キーの形は下の分割の判定が見る（写すときのキーは拾わない）
    if ((ts.isPropertyAssignment(parent) || ts.isBindingElement(parent)) && parent.name === node) return false;
    if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return false;
    return true;
  };
  const report = (node: ts.Node): void => {
    out.push({ file, line: lineOf(sf, node) + 1, text: node.getText(sf).slice(0, 60) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === property && !isAssignedTo(node)) report(node);
    if (ts.isStringLiteralLike(node) && node.text === property && isValueString(node)) {
      const access = node.parent;
      // `f['parentId'] = x`（書き込み）は拾わない。
      if (!(ts.isElementAccessExpression(access) && access.argumentExpression === node && isAssignedTo(access))) report(node);
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && isWantedKey(node.propertyName ?? node.name)) {
      report(node);
    }
    if (ts.isObjectLiteralExpression(node) && isDestructuringTarget(node)) {
      for (const p of node.properties) {
        if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && isWantedKey(p.name)) report(p);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const findParentIdReads = (file: string, text: string): Finding[] => readsOfProperty('parentId', file, text);

describe('§5.44 その年の上位領域は effectiveParentId で読む（B191）', () => {
  const finds = (body: string): number => findParentIdReads('src/ui/x.ts', body).length;

  it('走査の道具が生の読みと分割代入を拾い、書き込みと記録への写しのキーを通す', () => {
    expect(finds(`const p = f.parentId;`)).toBe(1);
    expect(finds(`const p = f?.parentId;`)).toBe(1);
    expect(finds(`const p = f['parentId'];`)).toBe(1);
    expect(finds(`const { parentId } = f;`)).toBe(1);
    expect(finds(`const { parentId: p } = f;`)).toBe(1);
    expect(finds(`features.map(({ id, parentId }) => [id, parentId]);`)).toBe(1);
    expect(finds(`if (a.parentId !== b.parentId) {}`)).toBe(2);
    expect(finds(`const { 'parentId': p } = f;`)).toBe(1);
    expect(finds(`const { ['parentId']: p } = f;`)).toBe(1);
    expect(finds(`let p; ({ parentId: p } = f);`)).toBe(1);
    expect(finds(`let parentId; ({ parentId } = f);`)).toBe(1);
    expect(finds(`let p; ({ a: { parentId: p } } = f);`)).toBe(1);
    expect(finds(`let parentId; for ({ parentId } of fs) {}`)).toBe(1);
    expect(finds(`const key = 'parentId' as const; const p = f[key];`)).toBe(1);
    expect(finds(`const has = 'parentId' in f;`)).toBe(1);
    // 読みでないもの。
    expect(finds(`const p = effectiveParentId(f, present);`)).toBe(0);
    expect(finds(`const row = { parentId: x };`)).toBe(0);
    expect(finds(`const row = { 'parentId': x };`)).toBe(0);
    expect(finds(`const rows = [{ parentId: x }];`)).toBe(0);
    expect(finds(`let y; y = { parentId: x };`)).toBe(0);
    expect(finds(`row.parentId = x;`)).toBe(0);
    expect(finds(`row['parentId'] = x;`)).toBe(0);
    expect(finds(`type K = Pick<Feature, 'parentId'>;`)).toBe(0);
  });

  it('src/ui と src/render の本体で生の parentId を読むファイルが、一覧（理由つき）と一致する', () => {
    const isBody = (f: string): boolean =>
      (f.startsWith('src/ui/') || f.startsWith('src/render/')) &&
      !/\.test(-d)?\.tsx?$/.test(f) &&
      !SCAN_FIXTURE_FILE_PATTERN.test(f);
    const found = scan(isBody, findParentIdReads);
    const reading = [...new Set(found.map((f) => f.file))].sort();
    const listed = Object.keys(RAW_PARENT_ID_READ_FILES).sort();
    const unlisted = found.filter((f) => !listed.includes(f.file));
    expect(
      unlisted.map((f) => `${f.file}:${String(f.line)} ${f.text}`),
      'その年の上位領域は src/domain/hierarchy/effective-parent.ts の effectiveParentId（か buildForest）で読む。生のまま読んでよいなら、scripts/test-lesson-rules.mjs の RAW_PARENT_ID_READ_FILES に理由つきで足す（開発ガイド §5.44。B191）',
    ).toEqual([]);
    expect(
      listed.filter((f) => !reading.includes(f)),
      'もう生の parentId を読んでいないファイルが一覧に残っている。scripts/test-lesson-rules.mjs の RAW_PARENT_ID_READ_FILES から外す',
    ).toEqual([]);
  });
});

/**
 * 名前 `names` の関数を、名前のまま呼んでいる箇所（定義・再エクスポート・プロパティとしての呼び出しは
 * 検出しない）。
 */
function callsTo(names: readonly string[]): (file: string, text: string) => Finding[] {
  return (file, text) => {
    const sf = parseSource(file, text);
    const out: Finding[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.includes(node.expression.text)) {
        out.push({ file, line: lineOf(sf, node) + 1, text: node.expression.text });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  };
}

/** 経度の継ぎ目を畳まない座標の比べ（`UNFOLDED_COORDINATE_COMPARES` の名前の関数）の呼び出し。 */
const findUnfoldedCoordinateCompares = callsTo(UNFOLDED_COORDINATE_COMPARES);

describe('§5.107 同じ点かを問う比べは samePointAcrossSeam を使う（B352）', () => {
  const finds = (body: string): number => findUnfoldedCoordinateCompares('src/domain/x.ts', body).length;

  it('走査の道具が畳まない比べの呼び出しを拾い、定義・再輸出・同じ点の比べを通す', () => {
    expect(finds(`if (quantizedEqual(a, b)) {}`)).toBe(1);
    expect(finds(`const same = coordinatesEqual(a, b) || quantizedEqual(a, b);`)).toBe(2);
    expect(finds(`xs.every((v, i) => quantizedEqual(v.coordinate, ys[i].coordinate));`)).toBe(1);
    expect(finds(`if (samePointAcrossSeam(a, b)) {}`)).toBe(0);
    expect(finds(`export function quantizedEqual(a: C, b: C): boolean { return true; }`)).toBe(0);
    expect(finds(`export { coordinatesEqual, quantizedEqual };`)).toBe(0);
  });

  it('src の本体で畳まない比べを呼ぶファイルが、一覧（理由つき）と一致する', () => {
    const isBody = (f: string): boolean =>
      f.startsWith('src/') &&
      !f.includes('/__bughunt__/') &&
      !/\.test(-d)?\.tsx?$/.test(f) &&
      !SCAN_FIXTURE_FILE_PATTERN.test(f);
    const found = scan(isBody, findUnfoldedCoordinateCompares);
    const calling = [...new Set(found.map((f) => f.file))].sort();
    const listed = Object.keys(UNFOLDED_COORDINATE_COMPARE_FILES).sort();
    const unlisted = found.filter((f) => !listed.includes(f.file));
    expect(
      unlisted.map((f) => `${f.file}:${String(f.line)} ${f.text}`),
      '「同じ点か」「動いていないか」を問う比べは src/domain/geo/seam.ts の samePointAcrossSeam（鍵は samePointKey）を使う。記録の体が表記まで揃っているかを問う所・連続の座標の幾何なら、scripts/test-lesson-rules.mjs の UNFOLDED_COORDINATE_COMPARE_FILES に理由つきで足す（開発ガイド §5.107。B352）',
    ).toEqual([]);
    expect(
      listed.filter((f) => !calling.includes(f)),
      'もう畳まない比べを呼んでいないファイルが一覧に残っている。scripts/test-lesson-rules.mjs の UNFOLDED_COORDINATE_COMPARE_FILES から外す',
    ).toEqual([]);
  });
});

describe('§5.116 アプリが境へ出し入れする形を作らない頂点は、年を分けて持たない（B368）', () => {
  it('src の本体で見ている年に歴史の錨を立てる書き込みを呼ぶ所が、一覧（数と理由つき）と一致する', () => {
    const found = scan(
      (f) => f.startsWith('src/') && !f.includes('/__bughunt__/') && !/\.test(-d)?\.tsx?$/.test(f) && !SCAN_FIXTURE_FILE_PATTERN.test(f),
      callsTo([PAST_EDIT_WRITE]),
    );
    const calls: Record<string, number> = {};
    for (const f of found) calls[f.file] = (calls[f.file] ?? 0) + 1;
    expect(
      calls,
      'アプリがする、形を作らない頂点の出入り・同じ点の付け替えは、見ている年に歴史の錨を立てずに src/domain/editing/shape-neutral-vertex.ts の部品で書く。形が本当に変わる書き込みか、利用者が自分でした頂点の削除・追加なら、scripts/test-lesson-rules.mjs の PAST_EDIT_WRITE_FILES の数と理由を直す（開発ガイド §5.116。B368）',
    ).toEqual(Object.fromEntries(Object.entries(PAST_EDIT_WRITE_FILES).map(([file, { calls: n }]) => [file, n])));
  });
});

/** オブジェクトの直書きで、名前 `field` の欄を書いている箇所。 */
function literalFieldsNamed(field: string): (file: string, text: string) => Finding[] {
  return (file, text) => {
    const sf = parseSource(file, text);
    const out: Finding[] = [];
    const visit = (node: ts.Node): void => {
      if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        ts.isObjectLiteralExpression(node.parent) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        node.name.text === field
      ) {
        out.push({ file, line: lineOf(sf, node) + 1, text: field });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
  };
}

describe('B1520 二次錨の印は、記録の写しで落とさない', () => {
  const isBody = (f: string): boolean =>
    f.startsWith('src/') && !f.includes('/__bughunt__/') && !/\.test(-d)?\.tsx?$/.test(f) && !SCAN_FIXTURE_FILE_PATTERN.test(f);
  const findMarkWrites = (file: string, text: string): Finding[] => [
    ...callsTo([SECONDARY_MARK_SETTER])(file, text),
    ...literalFieldsNamed(SECONDARY_MARK_FIELD)(file, text),
  ];

  it('検出器は、印を替える呼び出しと、直書きの欄を拾う', () => {
    const finds = (body: string): number => findMarkWrites('src/domain/x.ts', body).length;
    expect(finds(`const e = { anchor, start, end, secondary: false };`)).toBe(1);
    expect(finds(`const e = { ...entry, secondary };`)).toBe(1);
    expect(finds(`const e = withEntrySecondary(entry, true);`)).toBe(1);
    expect(finds(`if (entry.secondary) {}`)).toBe(0);
    expect(finds(`const e = copyAnchorEntry(entry, anchor, start, end);`)).toBe(0);
    expect(finds(`interface E { readonly secondary: boolean }`)).toBe(0);
  });

  it('src の本体で新しい歴史の錨を作る所が、一覧（数と理由つき）と一致する', () => {
    const found = scan(isBody, callsTo([NEW_HISTORY_ANCHOR]));
    const calls: Record<string, number> = {};
    for (const f of found) calls[f.file] = (calls[f.file] ?? 0) + 1;
    expect(
      calls,
      '元の記録がある所（分ける・切る・つなぐ・戻す・移す）は、src/domain/anchor-series.ts の copyAnchorEntry か withEntry… で元の記録から作る（createAnchorEntry は二次錨の印を落とす）。アプリの都合で足す記録は、理由を言って createEntryFor で作る。ユーザーが作った地物の最初の記録なら、scripts/test-lesson-rules.mjs の NEW_HISTORY_ANCHOR_FILES の数と理由を直す（B1520）',
    ).toEqual(Object.fromEntries(Object.entries(NEW_HISTORY_ANCHOR_FILES).map(([file, { calls: n }]) => [file, n])));
  });

  it('src の本体で二次錨の印を書くファイルが、一覧（理由つき）と一致する', () => {
    const found = scan(isBody, findMarkWrites);
    const writing = [...new Set(found.map((f) => f.file))].sort();
    const listed = Object.keys(SECONDARY_MARK_WRITE_FILES).sort();
    expect(
      found.filter((f) => !listed.includes(f.file)).map((f) => `${f.file}:${String(f.line)} ${f.text}`),
      '記録を欄ごとに組み直さず、src/domain/anchor-series.ts の copyAnchorEntry か withEntry… で元の記録から作る。足す記録の印は、理由（src/domain/anchor-write-reason.ts）を言って createEntryFor・splitOffEntry・withWriteMark で付ける。印を決める所なら、scripts/test-lesson-rules.mjs の SECONDARY_MARK_WRITE_FILES に理由つきで足す（B1520）',
    ).toEqual([]);
    expect(
      listed.filter((f) => !writing.includes(f)),
      'もう二次錨の印を書いていないファイルが一覧に残っている。scripts/test-lesson-rules.mjs の SECONDARY_MARK_WRITE_FILES から外す',
    ).toEqual([]);
  });
});

describe('§5.114 その年に存在する地物は、記録から読み取る（問 2）', () => {
  const isBodyIn =
    (...roots: readonly string[]) =>
    (f: string): boolean =>
      roots.some((r) => f.startsWith(r)) &&
      !f.includes('/__bughunt__/') &&
      !/\.test(-d)?\.tsx?$/.test(f) &&
      !SCAN_FIXTURE_FILE_PATTERN.test(f);

  it('走査の道具が呼び出しを拾い、定義とプロパティの呼び出しを通す', () => {
    const finds = (body: string): number => callsTo(RECORD_PRESENCE_READS)('src/domain/x.ts', body).length;
    expect(finds(`const p = featurePresence(hs, id, cal);`)).toBe(1);
    expect(finds(`const p = presenceOf(series, cal); const q = presenceOf(id);`)).toBe(2);
    expect(finds(`export function featurePresence(hs: H): I { return []; }`)).toBe(0);
    expect(finds(`const p = x.presenceOf(series);`)).toBe(0);
    expect(finds(`const p = existenceIntervals(index, id);`)).toBe(0);
  });

  it('src の本体で記録の区間を答える関数を呼ぶファイルが、一覧（理由つき）と一致する', () => {
    const found = scan(isBodyIn('src/'), callsTo(RECORD_PRESENCE_READS));
    const calling = [...new Set(found.map((f) => f.file))].sort();
    const listed = Object.keys(RECORD_PRESENCE_READ_FILES).sort();
    expect(
      found.filter((f) => !listed.includes(f.file)).map((f) => `${f.file}:${String(f.line)} ${f.text}`),
      '「その年に存在するか」「存在する区間」は src/domain/hierarchy/existence.ts の existenceIntervals（断面は existingSliceAt）で読む。記録の区間で足りるなら、scripts/test-lesson-rules.mjs の RECORD_PRESENCE_READ_FILES に理由つきで足す（開発ガイド §5.114。問 2）',
    ).toEqual([]);
    expect(
      listed.filter((f) => !calling.includes(f)),
      'もう記録の区間を答える関数を呼んでいないファイルが一覧に残っている。scripts/test-lesson-rules.mjs の RECORD_PRESENCE_READ_FILES から外す',
    ).toEqual([]);
  });

  it('src/ui と src/render の本体で resolveAt（とその包み）を呼ぶファイルが、一覧（理由つき）と一致する', () => {
    const found = scan(isBodyIn('src/ui/', 'src/render/'), callsTo(RAW_RESOLVE_AT_WRAPPERS));
    const calling = [...new Set(found.map((f) => f.file))].sort();
    const listed = Object.keys(RAW_RESOLVE_AT_FILES).sort();
    expect(
      found.filter((f) => !listed.includes(f.file)).map((f) => `${f.file}:${String(f.line)} ${f.text}`),
      'その年の地物と頂点は src/ui/live-lookup.ts の featuresAt・verticesAt（中核は src/domain/hierarchy/existence.ts の existingSliceAt）で引く。記録の錨そのものを引くなら、scripts/test-lesson-rules.mjs の RAW_RESOLVE_AT_FILES に理由つきで足す（開発ガイド §5.114。問 2）',
    ).toEqual([]);
    expect(
      listed.filter((f) => !calling.includes(f)),
      'もう resolveAt を呼んでいないファイルが一覧に残っている。scripts/test-lesson-rules.mjs の RAW_RESOLVE_AT_FILES から外す',
    ).toEqual([]);
  });
});
