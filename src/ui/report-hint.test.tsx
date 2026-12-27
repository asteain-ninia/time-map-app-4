// 開発者への報告案内（FR-117）はツールごとに複製を持たず、この 1 箇所で付ける。複製があった頃は、
// 追加のツールだけ「既に案内がある文」にもう 1 度付けていた。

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
