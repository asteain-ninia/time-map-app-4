// 時間軸の表示幅の文（B913）。
//
//   npx vitest run src/ui/timeline/rail-strings.test.ts

import { describe, expect, it } from 'vitest';

import { railSpanNote } from './rail-strings';

describe('railSpanNote', () => {
  it('B913: 1px が 1 時間より短い幅は分で言う（「0.0時間」にしない）', () => {
    expect(railSpanNote(1, 1000)).toBe('現在の表示幅は1.0日（1px ≒ 1.4分）');
    expect(railSpanNote(30, 1000)).toBe('現在の表示幅は30日（1px ≒ 43.2分）');
  });

  it('1 時間から先は、時間・日・年で言う', () => {
    expect(railSpanNote(100, 1000)).toContain('1px ≒ 2.4時間');
    expect(railSpanNote(3652.425, 1000)).toContain('1px ≒ 3.7日');
    expect(railSpanNote(3652425, 1000)).toContain('1px ≒ 10年');
  });
});
