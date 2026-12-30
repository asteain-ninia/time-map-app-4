// U22 visual-classification tests — 地物側（FR-82: アクティブと頂点選択コンテキストは別々の
// 視覚状態で、同時に有効になりうる）。頂点側（選択／ドラッグ中／表示上限）はハンドルの処理で
// 決まるため、単体テストはそちらにある（`ui/map/active-feature-handles.test.ts` の FR-110 の検査と
// 選択リングの免除、`render/edit-handles-layer.test.ts` の Dragging > Selected）。接続されていない
// 頂点側の分類器は B2 で廃止した。

import { describe, expect, it } from 'vitest';

import { FEATURE_HIGHLIGHT, classifyFeatureHighlights } from './visual';
import { fid, vidSet } from './fixtures';

describe('classifyFeatureHighlights (FR-82, 教訓 5.29)', () => {
  it('アクティブ地物のみ → Active だけ', () => {
    const m = classifyFeatureHighlights({
      activeFeature: fid('A'),
      vertexOwner: null,
      vertexIds: vidSet(),
    });
    expect(m.get(fid('A'))).toBe(FEATURE_HIGHLIGHT.Active);
    expect(m.size).toBe(1);
  });

  it('アクティブ無し + オーナー B の頂点選択 → B:Context', () => {
    const m = classifyFeatureHighlights({
      activeFeature: null,
      vertexOwner: fid('B'),
      vertexIds: vidSet('B-v0'),
    });
    expect(m.get(fid('B'))).toBe(FEATURE_HIGHLIGHT.Context);
    expect(m.size).toBe(1);
  });

  // FR-82 は「アクティブ地物」と「頂点選択コンテキスト地物」を別々の視覚状態として並べて
  // 規定しており、後者を「アクティブ地物が無いときだけ」に限定していない。頂点分岐は
  // オーナーを activeFeature へ昇格させないので、A をアクティブにしたまま B の頂点を掴む
  // 状態は実際に起こる（handle 層はその B のハンドルを描く）。その B が無強調のままだと
  // 「どの地物の頂点を掴んでいるのか」が画面から読めない。
  it('アクティブ A + 別オーナー B → A:Active と B:Context が同時に立つ', () => {
    const m = classifyFeatureHighlights({
      activeFeature: fid('A'),
      vertexOwner: fid('B'),
      vertexIds: vidSet('B-v0'),
    });
    expect(m.get(fid('A'))).toBe(FEATURE_HIGHLIGHT.Active);
    expect(m.get(fid('B'))).toBe(FEATURE_HIGHLIGHT.Context);
  });

  it('アクティブ A + 同じ A のオーナー → Active が勝ち Context は立たない (合成規則)', () => {
    const m = classifyFeatureHighlights({
      activeFeature: fid('A'),
      vertexOwner: fid('A'),
      vertexIds: vidSet('A-v0'),
    });
    expect(m.get(fid('A'))).toBe(FEATURE_HIGHLIGHT.Active);
    expect(m.size).toBe(1);
  });

  it('オーナーはあるが選択集合が空 → Context は立たない (教訓 5.18 空は空)', () => {
    const m = classifyFeatureHighlights({
      activeFeature: null,
      vertexOwner: fid('B'),
      vertexIds: vidSet(),
    });
    expect(m.size).toBe(0);
  });
});
