// B452: 報告の案内の文は中核と画面で同じ値を使う。値の一致だけでは、同じ文を
// 再び直書きしても緑になるので、文言表を含む実装の文字列も走査する。
import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { isUiTextExemptFile } from '../../scripts/ui-text-rule.mjs';
import { readSourceText } from './read-source-text';
import { MSG_AFFILIATION_INTERNAL } from '../domain/affiliation/messages';
import { MSG_INTERNAL_ERROR } from '../domain/consistency/messages';
import { MSG_INTERNAL_INCONSISTENCY } from '../domain/context-menu/messages';
import { MSG_MERGE_INTERNAL } from '../domain/merge/messages';
import { REPORT_HINT, withReportHint } from '../ui/strings';
import { ERROR_HANDLING_STRINGS } from '../ui/discovery/strings';
import { buildUserMessage, ERROR_SEVERITY } from '../ui/discovery/errors';

const root = fileURLToPath(new URL('../../', import.meta.url));
const hint = 'お手数ですが開発者へ報告してください。';
const internal = '内部処理で想定外の問題が発生しました。お手数ですが開発者へ報告してください。';

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (entry.isFile() && /\.tsx?$/.test(entry.name)) yield path;
  }
}

describe('B452: 開発者へ報告の案内を一つの文言表から読む', () => {
  it('領域ごとの公開名・画面の案内・改行や空白は以前と同じ', () => {
    expect(REPORT_HINT).toBe(hint);
    expect(ERROR_HANDLING_STRINGS.reportHint).toBe(hint);
    expect(ERROR_HANDLING_STRINGS.fallbackBody).toBe(
      'この部分の表示を中断しました。操作をやり直しても改善しない場合は、お手数ですが開発者へ報告してください。',
    );
    for (const message of [MSG_AFFILIATION_INTERNAL, MSG_INTERNAL_ERROR, MSG_INTERNAL_INCONSISTENCY, MSG_MERGE_INTERNAL]) {
      expect(message).toBe(internal);
      expect(withReportHint(message)).toBe(internal);
      expect(buildUserMessage(ERROR_SEVERITY.Unrecoverable, message)).toBe(internal);
    }
    expect(withReportHint('障害。')).toBe(`障害。\n${hint}`);
    expect(buildUserMessage(ERROR_SEVERITY.Unrecoverable, '障害。')).toBe(`障害。 ${hint}`);
    expect(buildUserMessage(ERROR_SEVERITY.Recoverable, '障害。')).toBe('障害。');
  });

  it('domain・ui の実装で完全に同じ報告案内を直書きするのは共通表の一箇所だけ', () => {
    const hits: string[] = [];
    for (const base of ['src/domain', 'src/ui']) {
      for (const path of sourceFiles(resolve(root, base))) {
        const relativePath = relative(root, path).split('\\').join('/');
        if (isUiTextExemptFile(relativePath)) continue;
        const source = readSourceText(path);
        // 文字列とテンプレートの各部品を見る。コメントに書かれた説明は拾わない。
        if (!source.includes(hint)) continue;
        const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
        const visit = (node: ts.Node): void => {
          if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && node.text.includes(hint)) {
            hits.push(relativePath);
          }
          ts.forEachChild(node, visit);
        };
        visit(file);
      }
    }
    expect(hits.sort()).toEqual(['src/domain/internal-error-messages.ts']);
  });
});
