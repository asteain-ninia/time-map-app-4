// B174: 線の辺に頂点を追加しなかったときの文には、面の辺のための「隣の地物の中へは引けない」という説明を
// 含めない。
import { describe, expect, it } from 'vitest';

import { APP_STRINGS } from './strings';

describe('APP_STRINGS.edgeAddNotPlacedLine（B174）', () => {
  it('理由（離した位置が押した位置と同じ）だけを言い、隣の地物の話をしない', () => {
    const text = APP_STRINGS.edgeAddNotPlacedLine;
    expect(text).toContain('離した位置が押した位置と同じ');
    expect(text).not.toContain('隣');
    expect(text).not.toContain('共有');
  });

  it('画面の文に「足す」を新しく使わず「追加」で言う', () => {
    expect(APP_STRINGS.edgeAddNotPlacedLine).toContain('追加');
    expect(APP_STRINGS.edgeAddNotPlacedLine).not.toContain('足');
  });

  it('面の辺のための文とは別の文である（面の文は今までどおり隣の話を続ける）', () => {
    expect(APP_STRINGS.edgeAddNotPlaced).toContain('隣');
    expect(APP_STRINGS.edgeAddNotPlaced).not.toBe(APP_STRINGS.edgeAddNotPlacedLine);
  });
});
