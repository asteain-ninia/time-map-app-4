// B94: 機械で検出できるパターンだけを防ぐ。教訓全体を検査できるとは限らない。
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { SCAN_FIXTURE_FILE_PATTERN } from '../../scripts/test-lesson-rules.mjs';
import { readSourceText } from './read-source-text';

const root = fileURLToPath(new URL('../../', import.meta.url));

function parse(file: string, source: string): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
}

function nodes(source: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function location(source: ts.SourceFile, node: ts.Node): string {
  return `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return expression;
}

/** 5.18: 空の集合への論理和補完そのものだけを拾う。配列が nullable の場合の存在判定などは対象外。 */
function emptyFallbacks(source: ts.SourceFile): string[] {
  return nodes(source).filter((node) => {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.BarBarToken) return false;
    const right = unwrap(node.right);
    return (ts.isArrayLiteralExpression(right) && right.elements.length === 0) ||
      (ts.isObjectLiteralExpression(right) && right.properties.length === 0);
  }).map((node) => location(source, node));
}

// §5.44 の実例のうち、既に集約した処理で、名前を手掛かりに自動で検出して防げるもの。関数を呼ぶ・
// 読み込む・結果を同じ名前の変数で受ける記述は定義とみなさない。
const sharedOwners: Readonly<Record<string, string>> = {
  moveRecordsOutOf: 'src/domain/affiliation/own-series.ts',
  missingAlwaysDrawnDecisions: 'src/ui/map/always-drawn.ts',
  cutDirectDomainsOf: 'src/domain/affiliation/direct-domain-records.ts',
  buildPieceShape: 'src/domain/piece-vertices.ts',
  applyCarve: 'src/domain/editing/apply-carve-proposal.ts',
};

function functionDefinitions(source: ts.SourceFile): { name: string; where: string }[] {
  const definitions: { name: string; where: string }[] = [];
  for (const node of nodes(source)) {
    let name: string | undefined;
    if (ts.isFunctionDeclaration(node) && node.body !== undefined) name = node.name?.text;
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const value = unwrap(node.initializer);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) name = node.name.text;
    }
    if (name !== undefined && Object.hasOwn(sharedOwners, name)) {
      definitions.push({ name, where: location(source, node) });
    }
  }
  return definitions;
}

function* productionSources(): Generator<ts.SourceFile> {
  const files = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src'], {
    cwd: root, encoding: 'utf8', maxBuffer: 1 << 24,
  }).split('\0'))]
    .filter((file) => /\.tsx?$/.test(file) && !/\.test(?:-d)?\.tsx?$/.test(file) &&
      !file.startsWith('src/test-support/') && !SCAN_FIXTURE_FILE_PATTERN.test(file) && existsSync(resolve(root, file)));
  for (const file of files) yield parse(file, readSourceText(resolve(root, file)));
}

describe('§5.18 空配列・空オブジェクトを論理和で補完しない', () => {
  it('空の配列・オブジェクトだけを拾い、明示的な分岐と nullish 補完を通す', () => {
    const source = parse('example.ts', [
      'a || [];', 'b || ({});', 'c ?? [];', 'd === undefined ? {} : d;',
      'if (nullableArray) use(nullableArray);', 's || defaultValue;', 'a || [1];', 'a || { x: 1 };',
      '// a || [];', 'const text = "a || [];";',
    ].join('\n'));
    expect(emptyFallbacks(source)).toEqual(['example.ts:1', 'example.ts:2']);
  });

  it('製品コード全体に空の集合への論理和補完が無い', () => {
    expect(scanProduction().emptyFallbacks).toEqual([]);
  });
});

describe('§5.44 集約した処理の同名定義をもう一度つくらない', () => {
  it('関数定義を拾い、import、呼び出し、結果の変数、注釈、型宣言は通す', () => {
    const source = parse('example.ts', [
      'function moveRecordsOutOf() {}',
      'const buildPieceShape = () => 1;',
      'const applyCarve = (function () {});',
      'import { cutDirectDomainsOf } from "./a";',
      'const missingAlwaysDrawnDecisions = someFunction();',
      'declare function cutDirectDomainsOf(): void;',
      '// function applyCarve() {}',
      'type cutDirectDomainsOf = () => void;',
    ].join('\n'));
    expect(functionDefinitions(source)).toEqual([
      { name: 'moveRecordsOutOf', where: 'example.ts:1' },
      { name: 'buildPieceShape', where: 'example.ts:2' },
      { name: 'applyCarve', where: 'example.ts:3' },
    ]);
  });

  it('製品コード全体で各処理は教訓の示す置き場に一つだけ定義されている', () => {
    const definitions = scanProduction().definitions;
    for (const [name, owner] of Object.entries(sharedOwners)) {
      const found = definitions.filter((definition) => definition.name === name);
      expect(found.map(({ file }) => file), found.map(({ where }) => where).join('\n')).toEqual([owner]);
    }
  });
});

// §5.73: 素性を入力する既知の 3 つの道具は、現在は useToolKeydown の共通入口に集約されている。その
// 入口の回避処理を false に戻さない。各道具の段の中身は同じとは限らない。
const editableEscapeTools = [
  'src/ui/add/AddToolController.tsx',
  'src/ui/knife/KnifeToolController.tsx',
  'src/ui/drill/DrillToolController.tsx',
];

function namedProperty(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  // 後のプロパティ・spread が前の値を上書きする可能性がある。
  for (const property of [...object.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) return undefined;
    if (property.name === undefined) continue;
    if (ts.isComputedPropertyName(property.name)) return undefined;
    if ((ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === name) {
      return ts.isPropertyAssignment(property) ? unwrap(property.initializer) : undefined;
    }
  }
  return undefined;
}

function usesEditableEscape(source: ts.SourceFile): boolean {
  const localNames = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.endsWith('/shell/useToolKeydown')) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if ((element.propertyName ?? element.name).text === 'useToolKeydown') localNames.add(element.name.text);
      }
    }
  }
  const calls = nodes(source).filter((node): node is ts.CallExpression =>
    ts.isCallExpression(node) && ts.isIdentifier(node.expression) && localNames.has(node.expression.text));
  if (calls.length !== 1) return false;
  const options = calls[0]?.arguments[0];
  if (options === undefined) return false;
  const object = unwrap(options);
  return ts.isObjectLiteralExpression(object) &&
    namedProperty(object, 'escapeInEditable')?.kind === ts.SyntaxKind.TrueKeyword;
}

describe('§5.73 素性入力中の Escape は共通の道具の入口で受ける', () => {
  it('本物の import と true の指定を確認する（別名 import は可、false・後からの上書きは不可）', () => {
    const importHook = 'import { useToolKeydown as listen } from "../shell/useToolKeydown";\n';
    expect(usesEditableEscape(parse('tool.tsx', importHook + 'listen({escapeInEditable: true});'))).toBe(true);
    expect(usesEditableEscape(parse('tool.tsx', importHook + 'listen({escapeInEditable: false});'))).toBe(false);
    expect(usesEditableEscape(parse('tool.tsx', importHook + 'listen({escapeInEditable: true, ...other});'))).toBe(false);
    expect(usesEditableEscape(parse('tool.tsx', importHook + 'listen({...other, escapeInEditable: true});'))).toBe(true);
    expect(usesEditableEscape(parse('tool.tsx', 'useToolKeydown({escapeInEditable: true});'))).toBe(false);
  });

  it.each(editableEscapeTools)('%s は共通入口で文字欄の Escape を受ける', (file) => {
    expect(usesEditableEscape(parse(file, readSourceText(resolve(root, file))))).toBe(true);
  });
});

// §5.81: ホイールイベントの登録で、同じブロック内の関数またはインライン関数が第 1 引数に対して
// preventDefault を呼んでいる場合だけを止める（他の関数に渡しただけのものは推測しない）。
type WheelHandler = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;

function wheelHandler(call: ts.CallExpression, argument: ts.Expression): WheelHandler | undefined {
  const value = unwrap(argument);
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
  if (!ts.isIdentifier(value)) return undefined;
  let scope: ts.Node | undefined = call.parent;
  while (scope !== undefined && !ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  if (scope === undefined) return undefined;
  for (const statement of scope.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === value.text) return statement;
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== value.text ||
        declaration.initializer === undefined) continue;
      const initial = unwrap(declaration.initializer);
      if (ts.isArrowFunction(initial) || ts.isFunctionExpression(initial)) return initial;
    }
  }
  return undefined;
}

function preventsWheelDefault(handler: WheelHandler): boolean {
  const parameter = handler.parameters[0]?.name;
  if (parameter === undefined || !ts.isIdentifier(parameter) || handler.body === undefined) return false;
  let prevents = false;
  let shadowed = false;
  const visit = (node: ts.Node): void => {
    // 同名の別変数があれば、元のイベントかをこの簡単な走査では判定しない。
    if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node)) &&
      node.name !== undefined && ts.isIdentifier(node.name) && node.name.text === parameter.text) shadowed = true;
    // 内側の関数は同名の引数を持ち得るので対象に含めない。
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'preventDefault' && ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === parameter.text) prevents = true;
    ts.forEachChild(node, visit);
  };
  visit(handler.body);
  return prevents && !shadowed;
}

function wheelRegistrations(source: ts.SourceFile): { where: string; passiveFalse: boolean }[] {
  const results: { where: string; passiveFalse: boolean }[] = [];
  for (const node of nodes(source)) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.name.text !== 'addEventListener') continue;
    const [event, listener, options] = node.arguments;
    if (event === undefined || !ts.isStringLiteralLike(event) || event.text !== 'wheel' ||
      listener === undefined) continue;
    const handler = wheelHandler(node, listener);
    if (handler === undefined || !preventsWheelDefault(handler)) continue;
    const object = options === undefined ? undefined : unwrap(options);
    results.push({
      where: location(source, node),
      passiveFalse: object !== undefined && ts.isObjectLiteralExpression(object) &&
        namedProperty(object, 'passive')?.kind === ts.SyntaxKind.FalseKeyword,
    });
  }
  return results;
}

describe('§5.81 preventDefault するネイティブホイールは passive:false で張る', () => {
  it('自身のイベントを止める登録だけを拾い、順序も見る', () => {
    const source = parse('wheel.ts', [
      'el.addEventListener("wheel", (e) => e.preventDefault());',
      'el.addEventListener("wheel", (e) => e.preventDefault(), {passive:true});',
      'el.addEventListener("wheel", (e) => e.preventDefault(), {passive:false});',
      'el.addEventListener("wheel", (e) => e.preventDefault(), {passive:false, ...opts});',
      'el.addEventListener("wheel", (e) => e.preventDefault(), {...opts, passive:false});',
      'const handler = (e: WheelEvent) => { e.preventDefault(); };',
      'el.addEventListener("wheel", handler, {passive:false});',
      'el.addEventListener("wheel", (e) => report(e), {passive:true});',
      'el.addEventListener("wheel", (e) => { const later = (e) => e.preventDefault(); });',
      'el.addEventListener("click", handler);',
      'el.addEventListener("wheel", (e) => { { const e = other; e.preventDefault(); } });',
    ].join('\n'));
    expect(wheelRegistrations(source)).toEqual([
      { where: 'wheel.ts:1', passiveFalse: false }, { where: 'wheel.ts:2', passiveFalse: false },
      { where: 'wheel.ts:3', passiveFalse: true }, { where: 'wheel.ts:4', passiveFalse: false },
      { where: 'wheel.ts:5', passiveFalse: true }, { where: 'wheel.ts:7', passiveFalse: true },
    ]);
  });

  it('製品コード全体で識別できる登録はいずれも passive:false', () => {
    const registrations = scanProduction().wheelRegistrations;
    expect(registrations.filter(({ passiveFalse }) => !passiveFalse)).toEqual([]);
    // 既知の経路を走査できることも確かめる。走査が何も検出せずに通過するのを防ぐ。
    for (const file of ['src/ui/timeline/Timeline.tsx', 'src/ui/map/mount/input.ts',
      'src/ui/survey/SurveyToolController.tsx', 'src/ui/shell/ToolInputBridge.tsx']) {
      expect(registrations.some(({ where }) => where.startsWith(file + ':')), file).toBe(true);
    }
  });
});

// §5.67: ツールは、自分が触れていない選択まで消してしまう SessionStore の clearSelection を
// 直接使わない。自分の対象だけを消す reparent.clearSelection などは別の操作。
function sessionSelectionClears(source: ts.SourceFile): string[] {
  const finds: string[] = [];
  for (const node of nodes(source)) {
    if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'clearSelection') continue;
    const state = unwrap(node.expression);
    if (!ts.isCallExpression(state) || !ts.isPropertyAccessExpression(state.expression) ||
      state.expression.name.text !== 'getState') continue;
    const receiver = unwrap(state.expression.expression);
    if ((ts.isIdentifier(receiver) && receiver.text === 'store') ||
      (ts.isPropertyAccessExpression(receiver) && ts.isIdentifier(receiver.expression) &&
        receiver.expression.text === 'props' && receiver.name.text === 'store')) {
      finds.push(location(source, node));
    }
  }
  return finds;
}

describe('§5.67 道具はセッション全体の選択を直接消さない', () => {
  it('SessionStore の直接の読み取りだけを拾い、道具自身の選択解除は通す', () => {
    const source = parse('tool.tsx', [
      'store.getState().clearSelection();',
      'props.store.getState().clearSelection();',
      'const clear = store.getState().clearSelection;',
      'reparent.clearSelection();', 'otherStore.getState().clearSelection();',
      'unpromoteOwnTarget();', '// store.getState().clearSelection();',
    ].join('\n'));
    expect(sessionSelectionClears(source)).toEqual(['tool.tsx:1', 'tool.tsx:2', 'tool.tsx:3']);
  });

  it('現行の道具のコントローラに全選択を消す直接の呼び出しが無い', () => {
    const scanned = scanProduction();
    expect(scanned.toolControllers).toEqual(expect.arrayContaining([
      'src/ui/add/AddToolController.tsx', 'src/ui/drill/DrillToolController.tsx',
      'src/ui/knife/KnifeToolController.tsx', 'src/ui/merge/MergeToolController.tsx',
      'src/ui/reparent/ReparentToolController.tsx', 'src/ui/ring-edit/RingEditToolController.tsx',
      'src/ui/survey/SurveyToolController.tsx',
    ]));
    expect(scanned.selectionClears).toEqual([]);
  });
});

interface RepoScan {
  readonly emptyFallbacks: string[];
  readonly definitions: { name: string; file: string; where: string }[];
  readonly wheelRegistrations: ReturnType<typeof wheelRegistrations>;
  readonly toolControllers: string[];
  readonly selectionClears: string[];
  bundledPorts: string[];
}

let cachedScan: RepoScan | undefined;

/** 全ファイルを 1 回だけ読み込み、構文木を保持しない。検査ごとに解析を繰り返さない。 */
function scanProduction(): RepoScan {
  if (cachedScan !== undefined) return cachedScan;
  const result: RepoScan = {
    emptyFallbacks: [], definitions: [], wheelRegistrations: [], toolControllers: [], selectionClears: [],
    bundledPorts: [],
  };
  for (const source of productionSources()) {
    result.emptyFallbacks.push(...emptyFallbacks(source));
    result.definitions.push(...functionDefinitions(source).map(({ name, where }) => ({
      name, file: source.fileName, where,
    })));
    result.wheelRegistrations.push(...wheelRegistrations(source));
    if (source.fileName.startsWith('src/ui/')) result.bundledPorts.push(...bundledPortsPassed(source));
    if (source.fileName.startsWith('src/ui/') && source.fileName.endsWith('ToolController.tsx')) {
      result.toolControllers.push(source.fileName);
      result.selectionClears.push(...sessionSelectionClears(source));
    }
  }
  result.toolControllers.sort();
  cachedScan = result;
  return result;
}

// §5.101: 確定処理をまとめたものの `.ports` は重なり検出が空のため、`ports:` へそのまま渡さない（展開して
// 渡す形も同様）。地図描画用の `render.ports` はカメラなどの入口であり、確定処理とは関係しない。変数に
// 代入してから渡す記述は検出対象外。
function bundledPortsPassed(source: ts.SourceFile): string[] {
  const isBundled = (value: ts.Expression): boolean => {
    const target = unwrap(value);
    return ts.isPropertyAccessExpression(target) && target.name.text === 'ports' &&
      !(ts.isIdentifier(target.expression) && target.expression.text === 'render');
  };
  return nodes(source).filter((node) => {
    if (!ts.isPropertyAssignment(node) || !ts.isIdentifier(node.name) || node.name.text !== 'ports') return false;
    const value = unwrap(node.initializer);
    return isBundled(value) || (ts.isObjectLiteralExpression(value) &&
      value.properties.some((property) => ts.isSpreadAssignment(property) && isBundled(property.expression)));
  }).map((node) => location(source, node));
}

describe('§5.101 束ねの ports を確定の入口へそのまま渡さない', () => {
  it('そのまま渡す形と展開して渡す形を拾い、runProcess と描画の ports は通す', () => {
    const source = parse('example.ts', [
      'confirm({ ports: binding.ports });',
      'confirm({ ports: { ...props.binding.ports, now } });',
      'confirm({ runProcess: binding.startProcess });',
      'createInput({ ports: render.ports });',
      'const next = binding.ports.applyProposal(root, proposal);',
    ].join('\n'));
    expect(bundledPortsPassed(source)).toEqual(['example.ts:1', 'example.ts:2']);
  });

  it('src/ui の製品コードに渡している箇所が無い', () => {
    expect(scanProduction().bundledPorts).toEqual([]);
  });
});

// §5.88 の元の再発例（explore-r1/r2）だけを防ぐ。任意で表示される継承先の板は、クリック直後の
// isVisible では判定できない。ほかの板や手順で待機が必要かどうかは、この検査から推測しない。
function memberCall(expression: ts.Node, variable: string, name: string): ts.CallExpression | undefined {
  return ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === name && ts.isIdentifier(expression.expression.expression) &&
    expression.expression.expression.text === variable ? expression : undefined;
}

function optionalChooserWait(statement: ts.Statement, variable: string): boolean {
  if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression)) return false;
  const caught = statement.expression.expression;
  if (!ts.isCallExpression(caught) || !ts.isPropertyAccessExpression(caught.expression) ||
    caught.expression.name.text !== 'catch') return false;
  const wait = memberCall(caught.expression.expression, variable, 'waitFor');
  const options = wait?.arguments[0];
  const onTimeout = caught.arguments[0];
  if (options === undefined || !ts.isObjectLiteralExpression(options) ||
    onTimeout === undefined || !ts.isArrowFunction(onTimeout) || ts.isBlock(onTimeout.body)) return false;
  const state = namedProperty(options, 'state');
  const timeout = namedProperty(options, 'timeout');
  // ここは「出ないなら先へ進む」既知の経路。時間切れを失敗にする形には戻さない。
  return state !== undefined && ts.isStringLiteral(state) && state.text === 'visible' &&
    timeout !== undefined && ts.isNumericLiteral(timeout) && Number.isFinite(Number(timeout.text)) && Number(timeout.text) > 0 &&
    (onTimeout.body.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isIdentifier(onTimeout.body) && onTimeout.body.text === 'undefined'));
}

function unguardedChooserReads(source: ts.SourceFile): string[] {
  const findings: string[] = [];
  for (const block of nodes(source).filter(ts.isBlock)) {
    const chooserNames = new Map<string, boolean>();
    for (const statement of block.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const { name, initializer } of statement.declarationList.declarations) {
          if (!ts.isIdentifier(name) || initializer === undefined || !ts.isCallExpression(initializer) ||
            !ts.isPropertyAccessExpression(initializer.expression) ||
            initializer.expression.name.text !== 'getByTestId') continue;
          const id = initializer.arguments[0];
          if (id !== undefined && ts.isStringLiteralLike(id) && id.text === 'knife-choose-0') {
            chooserNames.set(name.text, false);
          }
        }
      }
      for (const [name, waited] of chooserNames) {
        if (optionalChooserWait(statement, name)) chooserNames.set(name, true);
        if (ts.isIfStatement(statement) && nodes(statement.expression).some((n) => memberCall(n, name, 'isVisible') !== undefined) &&
          !waited) findings.push(location(source, statement));
      }
    }
  }
  return findings;
}

describe('§5.88 探索の分割後の任意の継承先の板を待つ', () => {
  const assign = 'const choose = page.getByTestId("knife-choose-0");';
  const optionalRead = 'if (await choose.isVisible().catch(() => false)) await choose.click();';
  const wait = 'await choose.waitFor({state:"visible", timeout: 1000}).catch(() => undefined);';
  const fixture = (...lines: string[]): ts.SourceFile => parse('explore.ts', 'async function f() {\n' + lines.join('\n') + '\n}');
  it('待たない・待つ順が逆・await 無し・無期限・時間切れが失敗の形を拾う', () => {
    expect(unguardedChooserReads(fixture(assign, wait, optionalRead))).toEqual([]);
    expect(unguardedChooserReads(fixture(assign, optionalRead))).toEqual(['explore.ts:3']);
    expect(unguardedChooserReads(fixture(assign, optionalRead, wait))).toEqual(['explore.ts:3']);
    expect(unguardedChooserReads(fixture(assign, wait.replace('await ', ''), optionalRead))).toEqual(['explore.ts:4']);
    expect(unguardedChooserReads(fixture(assign, wait.replace('1000', '0'), optionalRead))).toEqual(['explore.ts:4']);
    expect(unguardedChooserReads(fixture(assign, wait.replace('.catch(() => undefined)', ''), optionalRead))).toEqual(['explore.ts:4']);
    expect(unguardedChooserReads(fixture(assign.replace('knife-choose-0', 'some-other-id'), optionalRead))).toEqual([]);
  });

  it.each(['e2e/__bughunt__/explore-r1.spec.ts', 'e2e/__bughunt__/explore-r2.spec.ts'])(
    '%s では任意の板を待ってから見えるか読む', (file) => {
      expect(unguardedChooserReads(parse(file, readSourceText(resolve(root, file))))).toEqual([]);
    },
  );
});

// §5.45: 輪の関係の計算は格子の目盛りで行うと決めている。この場所に度で交点を作る述語を持ち
// 込まない。ほかの幾何処理の座標の由来はこの検査で判定しない。
function degreePredicatesImported(source: ts.SourceFile): string[] {
  const forbidden = new Set(['segmentsIntersect', 'pointInPolygon']);
  const findings: string[] = [];
  const namespaces = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== './predicates' || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly && forbidden.has((element.propertyName ?? element.name).text)) {
          findings.push(location(source, element));
        }
      }
    } else if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    }
  }
  for (const node of nodes(source)) {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text) && forbidden.has(node.name.text)) {
      findings.push(location(source, node));
    }
  }
  return findings;
}

describe('§5.45 輪の関係は目盛りの整数で比べる', () => {
  it('度の述語は別名での読み込みも拾い、目盛りの述語と別のモジュールの同名を通す', () => {
    const fixture = parse('example.ts', [
      'import { segmentsIntersect as intersect, pointInPolygon } from "./predicates";',
      'import { segmentRelation, pointInCells } from "./predicates";',
      'import { segmentsIntersect } from "./other";',
      'import * as p from "./predicates";',
      'p.segmentRelation(a,b,c,d);', 'p.segmentsIntersect(a,b,c,d);',
      '// p.pointInPolygon(a,b);',
      'import type { segmentsIntersect as IntersectionFn } from "./predicates";',
    ].join('\n'));
    expect(degreePredicatesImported(fixture)).toEqual(['example.ts:1', 'example.ts:1', 'example.ts:6']);
  });

  it('輪の関係の唯一の置き場は度の述語を使わない', () => {
    const file = 'src/domain/geometry/ring-relation.ts';
    expect(degreePredicatesImported(parse(file, readSourceText(resolve(root, file))))).toEqual([]);
  });
});
