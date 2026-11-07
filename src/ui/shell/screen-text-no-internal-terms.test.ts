// 画面に出る文に、画面に無い呼び名を出さない（バグ狩り 2026-11-08 の 2 回目 1-5）。
//
// 所有者の決まり: 画面に出す語は `docs/要件定義書.md` §6 の用語集の語と、画面に実際に出ている見出しの
// 名前だけ。設計書や担当の報告の語（素性欄・時刻レール・錨レーン）は画面のどこにも出ていない。
// 文言の表（`strings.ts`・`messages.ts`・`*-strings.ts`）の、コメントでない行を読んで見る。

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { readSourceText } from '../../test-support/read-source-text';

const FORBIDDEN = ['素性欄', '時刻レール', '錨レーン', '素性の変更'] as const;
const UI_DIR = join(process.cwd(), 'src', 'ui');

function tableFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...tableFiles(full));
    else if (name === 'strings.ts' || name === 'messages.ts' || name.endsWith('-strings.ts')) out.push(full);
  }
  return out;
}

describe('画面に出る文の表に、内部の呼び名が無い（1-5）', () => {
  const files = tableFiles(UI_DIR);
  it('文言の表が見つかる', () => {
    expect(files.length).toBeGreaterThan(5);
  });
  for (const word of FORBIDDEN) {
    it(`「${word}」は文言の表のコメントでない行に出ない`, () => {
      const hits: string[] = [];
      for (const file of files) {
        readSourceText(file)
          .split(/\r?\n/)
          .forEach((line, i) => {
            if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
            if (line.includes(word)) hits.push(`${file}:${String(i + 1)}`);
          });
      }
      expect(hits).toEqual([]);
    });
  }
});
