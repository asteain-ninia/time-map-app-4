// 開発者へ報告の案内（FR-117）は道具ごとに写しを持たず、この 1 本で付ける。
// 写しがあった頃、追加の道具だけ「既に案内がある文」にもう 1 度付けていた。

import { describe, expect, it } from 'vitest';

import { REPORT_HINT, withReportHint } from './strings';

describe('withReportHint (FR-117)', () => {
  it('案内の無い文には改行して 1 度だけ付ける', () => {
    expect(withReportHint('内部エラーが発生しました。')).toBe(
      `内部エラーが発生しました。\n${REPORT_HINT}`,
    );
  });

  it('既に案内のある文には重ねて付けない', () => {
    const message = '内部処理で想定外の問題が発生しました。お手数ですが開発者へ報告してください。';
    expect(withReportHint(message)).toBe(message);
  });
});
