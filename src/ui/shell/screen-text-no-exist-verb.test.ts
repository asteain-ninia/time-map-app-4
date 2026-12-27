// 地物について「居る／居ない」を画面の文に使わない（所有者の裁定 2026-11-03。バグ狩り 2026-11-08 の 3 回目 1-10）。
// 「存在する／存在しない」「ありません」と表記する。文言の表（コメントでない行）に「居」が入ったら失敗する。

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readSourceText } from '../../test-support/read-source-text';

const ROOTS = ['ui', 'domain', 'shell'].map((d) => join(process.cwd(), 'src', d));

function tableFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tableFiles(full));
    else if (
      !name.endsWith('.test.ts') &&
      (name === 'strings.ts' || name === 'messages.ts' || name.endsWith('-strings.ts') || name.endsWith('-messages.ts'))
    ) {
      out.push(full);
    }
  }
  return out;
}

describe('画面に出る文の表に「居る／居ない」が無い（1-10）', () => {
  const files = ROOTS.flatMap(tableFiles);
  it('文言の表が見つかる', () => {
    expect(files.length).toBeGreaterThan(10);
  });
  it('コメントでない行に「居」が出ない', () => {
    const hits: string[] = [];
    for (const file of files) {
      readSourceText(file)
        .split(/\r?\n/)
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          if (line.includes('居')) hits.push(`${file}:${String(i + 1)}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
