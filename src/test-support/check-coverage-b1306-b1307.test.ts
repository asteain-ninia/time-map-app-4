// 短い確認と型検査の入口が、静的 import の外にある検査も拾うこと。
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

/**
 * 本物の check.mjs を別プロセスで呼ぶ。子コマンドの実行だけを置き換え（型・lint・E2E の
 * 全部を試験の中でもう一度走らせない）、その実行計画を得る。git の応答は文章だけ変えた場合。
 */
function commandsForTextOnlyChange(): readonly string[] {
  const script = `
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const calls = [];
    cp.spawnSync = (command) => {
      calls.push(command);
      return { status: 0, stdout: command.includes('diff --name-only') ? 'manual/site/operations.json\\n' : '', stderr: '' };
    };
    syncBuiltinESMExports();
    await import(${JSON.stringify(pathToFileURL(join(root, 'scripts/check.mjs')).href)});
    console.log('CHECK_COMMANDS=' + JSON.stringify(calls));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: root, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  const line = result.stdout.split('\n').find((s) => s.startsWith('CHECK_COMMANDS='));
  expect(line).toBeDefined();
  return JSON.parse(line!.slice('CHECK_COMMANDS='.length)) as string[];
}

describe('B1306: 短い確認がソース・CSS・マニュアル原稿を読み取る検査を必ず走らせる', () => {
  const commands = commandsForTextOnlyChange();
  const changed = commands.find((command) => command.startsWith('npx vitest run --changed'));
  const text = commands.find((command) => command.startsWith('npx vitest run ') && !command.includes('--changed'));
  it('import をたどる検査と文字として読む検査を別々に走らせる（文章だけなら実機を起動しない）', () => {
    expect(changed).toBeDefined();
    expect(text).toBeDefined();
    expect(commands.indexOf(changed!)).toBeLessThan(commands.indexOf(text!));
    expect(commands.some((command) => command.includes('playwright test'))).toBe(false);
    expect(text?.split(' ')).toContain('src/test-support/');
  });

  it.each([
    'src/ui/shell/screen-text-no-exist-verb.test.ts',
    'src/ui/shell/screen-text-no-internal-terms.test.ts',
    'src/ui/untrusted-file-values.test.tsx',
    'src/ui/reparent/reparent-layout.test.tsx',
    'src/ui/app-manual-operations.test.tsx',
    'src/ui/app-manual-world-circling.test.tsx',
    'manual/tools/line-point-color.test.ts',
  ])('文字として読む検査 %s を実行計画に含む', (file) => {
    expect(text?.split(' ')).toContain(file);
  });
});

describe('B1307: src/test-support の検査も型検査の入口に含まれる', () => {
  // TypeScript 自身が解決したルートファイルで見る（include の文字列だけで判定しない）。
  const config = ts.readConfigFile(join(root, 'tsconfig.web.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const norm = (file: string): string => resolve(file).replaceAll('\\', '/');
  const roots = new Set(parsed.fileNames.map(norm));
  const support = join(root, 'src/test-support');
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });

  it('旧来の検査と、今ある補助・検査のすべてがルートに含まれる（下位の置き場も含む）', () => {
    expect(config.error).toBeUndefined();
    expect(parsed.errors).toEqual([]);
    expect(roots.has(norm(join(support, 'mixed-command-history.property.test.ts')))).toBe(true);
    const all = files(support);
    expect(all.length).toBeGreaterThan(10);
    expect(all.filter((file) => !roots.has(norm(file))).map((file) => file.slice(support.length + 1))).toEqual([]);
  });
});
