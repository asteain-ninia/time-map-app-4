// Q229: 本体から検査・計測専用の部品を読み込まないことを、本物の ESLint 設定で固定する。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { beforeAll, expect, it } from 'vitest';

const root = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const boundaryRule = 'import/no-restricted-paths';
const boundaryMessage = '本体から検査・計測専用の部品を読まない';
let lint: ESLint;
beforeAll(() => { lint = new ESLint({ cwd: root }); });

async function messages(code: string, filename: string): Promise<ESLint.LintResult['messages']> {
  const result = await lint.lintText(code, { filePath: path.join(root, filename) });
  return result.flatMap(r => r.messages);
}

async function blocked(code: string, filename: string): Promise<boolean> {
  return (await messages(code, filename)).some(m => m.ruleId === boundaryRule && m.message.includes(boundaryMessage));
}

it.each([
  ['import', "import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';"],
  ['export', "export * from '../persistence/fixtures';"],
  ['別の相対表記', "import '../geometry/../persistence/fixtures.ts';"],
  ['型だけ', "import type { Example } from '../persistence/fixtures';"],
  ['動的 import', "void import('../persistence/fixtures');"],
  ['require', "void require('../persistence/fixtures');"],
  ['arbitraries', "import '../geometry/arbitraries';"],
  ['test-support', "import '../../test-support/fast-expect';"],
])('本体の %s で検査用部品を読めない', async (_, code) => {
  expect(await blocked(code, 'src/domain/perf/__production_probe__.ts')).toBe(true);
});

it.each([
  "export * from './feature-benchmark';",
  "void import('./perf/harness');",
  "import './fake-canvas';",
])('描画本体の検査・計測経路を止める: %s', async code => {
  expect(await blocked(code, 'src/render/__production_probe__.ts')).toBe(true);
});

it.each([
  ['正規の定義', "import '../persistence/default-ui-settings';", 'src/domain/perf/__production_probe__.ts'],
  ['単体の材料', "import '../persistence/fixtures';", 'src/domain/perf/__production_probe__.test.ts'],
  ['検査の補助', "import '../domain/persistence/fixtures';", 'src/test-support/__production_probe__.ts'],
  ['計測用ハーネス', "import '../feature-benchmark';", 'src/render/perf/__production_probe__.ts'],
  ['計測用の描画先', "import './fake-canvas';", 'src/render/feature-benchmark.ts'],
])('許された %s は止めない', async (_, code, filename) => {
  expect(await blocked(code, filename)).toBe(false);
});

it('既存の層境界もそのまま保つ', async () => {
  const result = await messages("import '../render/camera';", 'src/domain/__production_probe__.ts');
  expect(result.some(m => m.ruleId === boundaryRule && !m.message.includes(boundaryMessage))).toBe(true);
});
