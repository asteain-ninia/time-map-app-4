// Canvas 再描画購読の WATCH 集合 (教訓 5.35 / 5.7).
//
// 合成ルートの `editHandles` getter は `selection.vertexIds` /
// `selection.transient` を読む。その getter を再評価させる store 購読が
// domain / currentTime / activeFeature / mode / displayControl / filter /
// グリッド系だけを比較すると、頂点選択の変化を取りこぼす。頂点選択は
// activeFeature を変えない (reducer の HIT_KIND.Vertex 分岐は activeFeature を
// 触らない) ので、地物が既に active な状態で頂点をクリックしても watch 対象が
// 全て不変 → 早期 return → requestRedraw() が呼ばれず、シアンの選択リングが
// 出ないことになる。
//
// したがって「どの状態が描画に効くか」を手書きの let 変数列ではなく **純粋関数** に
// 集約し、ここで固定する。getter が読む値は必ずこの WATCH に現れる、が不変条件。

import { describe, expect, it } from 'vitest';

import { asFeatureId, asVertexId } from '../../domain/ids';

import { redrawWatch, redrawWatchChanged, type RedrawWatchInput } from './redraw-watch';

/** 最小の watch 入力 (構造スライス — store 全体には依存しない, 教訓 5.34). */
function baseState(): RedrawWatchInput {
  return {
    domain: { tag: 'domain' },
    currentTime: { tag: 'time' },
    selection: {
      activeFeature: null,
      vertexIds: new Set(),
      vertexOwner: null,
      transient: { phase: 'idle' },
    },
    activeFeature: null,
    mode: 'edit',
    activeTool: null,
    displayControl: { tag: 'display' },
    gridVisibleOverride: null,
    gridEmphasisVisible: true,
    filter: { tag: 'filter' },
    projectSettings: {
      areaLabelOccupancyThreshold: 0.2,
      gridSpacingDeg: 10,
      gridColor: '#888888',
      gridOpacity: 0.5,
      gridEmphasisColor: '#cc3333',
      gridEmphasisOpacity: 1,
      gridVisible: true,
    },
    appSettings: { vertexMarkerCap: 2000, fitNamesToArea: true },
  };
}

/** SelectionState を「頂点セットだけ差し替えた」新しい値に (store は丸ごと差し替える). */
function withVertices(s: RedrawWatchInput, ids: readonly string[]): RedrawWatchInput {
  return {
    ...s,
    selection: {
      ...s.selection,
      vertexIds: new Set(ids.map((id) => asVertexId(id))),
      vertexOwner: ids.length === 0 ? null : asFeatureId('leaf-1'),
    },
  };
}

describe('redrawWatch (Canvas 再描画の watch 集合)', () => {
  it('無変化なら再描画を要求しない (同一値 = 早期 return)', () => {
    const s = baseState();
    expect(redrawWatchChanged(redrawWatch(s), redrawWatch(s))).toBe(false);
  });

  it('【回帰】activeFeature が不変でも頂点選択が変われば再描画を要求する', () => {
    // 要点: 地物 A が既に active な状態で A の頂点をクリック
    // → activeFeature / mode / displayControl / filter は全て不変。
    const before = baseState();
    const after = withVertices(before, ['leaf-1-0']);
    expect(after.activeFeature).toBe(before.activeFeature);
    expect(redrawWatchChanged(redrawWatch(before), redrawWatch(after))).toBe(true);
  });

  it('【回帰】別の頂点への選択切り替え / 選択解除も再描画を要求する', () => {
    const one = withVertices(baseState(), ['leaf-1-0']);
    const other = withVertices(baseState(), ['leaf-1-1']);
    const none = withVertices(baseState(), []);
    expect(redrawWatchChanged(redrawWatch(one), redrawWatch(other))).toBe(true);
    expect(redrawWatchChanged(redrawWatch(one), redrawWatch(none))).toBe(true);
  });

  it('【回帰】transient (矩形ドラフト / 頂点ドラッグ) の遷移も再描画を要求する', () => {
    const before = baseState();
    const after: RedrawWatchInput = {
      ...before,
      selection: { ...before.selection, transient: { phase: 'vertexDrag' } },
    };
    expect(redrawWatchChanged(redrawWatch(before), redrawWatch(after))).toBe(true);
  });

  it('アクティブ地物 / モード / ツールの変化を検出する', () => {
    const s = baseState();
    expect(
      redrawWatchChanged(
        redrawWatch(s),
        redrawWatch({ ...s, activeFeature: asFeatureId('leaf-1') }),
      ),
    ).toBe(true);
    expect(redrawWatchChanged(redrawWatch(s), redrawWatch({ ...s, mode: 'view' }))).toBe(
      true,
    );
    // FR-110 / HB3-6: ナイフ等の専用オーバーレイを持つツールに切り替えると編集ハンドルは
    // 消える (editHandles が activeTool を読む) ので、ツール変更も watch 対象。
    expect(
      redrawWatchChanged(redrawWatch(s), redrawWatch({ ...s, activeTool: 'edit-knife' })),
    ).toBe(true);
  });

  it('既存の watch 軸 (domain / 時刻 / 表示制御 / フィルタ / グリッド / 面積閾値) を維持する', () => {
    const s = baseState();
    const changed: RedrawWatchInput[] = [
      { ...s, domain: { tag: 'domain2' } },
      { ...s, currentTime: { tag: 'time2' } },
      { ...s, displayControl: { tag: 'display2' } },
      { ...s, filter: { tag: 'filter2' } },
      { ...s, projectSettings: { ...s.projectSettings, areaLabelOccupancyThreshold: 0.9 } },
      { ...s, projectSettings: { ...s.projectSettings, gridSpacingDeg: 5 } },
      { ...s, projectSettings: { ...s.projectSettings, gridColor: '#ff0000' } },
      { ...s, projectSettings: { ...s.projectSettings, gridOpacity: 0.1 } },
      { ...s, projectSettings: { ...s.projectSettings, gridEmphasisColor: '#123456' } },
      { ...s, projectSettings: { ...s.projectSettings, gridEmphasisOpacity: 0.4 } },
      { ...s, projectSettings: { ...s.projectSettings, gridVisible: false } },
      // FR-13 / K-6: 上部バーのトグルが書き込む **セッション限りの上書き**。ここを watch に入れ
      // 忘れると、押しても線が消えない（設定は変わらないため他の watch も動かない）。
      { ...s, gridVisibleOverride: false },
    ];
    for (const next of changed) {
      expect(redrawWatchChanged(redrawWatch(s), redrawWatch(next))).toBe(true);
    }
  });

  it('面情報の名前の描き方を切り替えたら、すぐに描き直す', () => {
    const s = baseState();
    const after: RedrawWatchInput = { ...s, appSettings: { ...s.appSettings, fitNamesToArea: false } };
    expect(redrawWatchChanged(redrawWatch(s), redrawWatch(after))).toBe(true);
  });

  it('FR-110 頂点マーカー表示上限の変更も即時反映される (editHandles が読む値)', () => {
    const s = baseState();
    const after: RedrawWatchInput = { ...s, appSettings: { ...s.appSettings, vertexMarkerCap: 0 } };
    expect(redrawWatchChanged(redrawWatch(s), redrawWatch(after))).toBe(true);
  });

  it('watch は固定長で、値の同一性 (===) だけで比較する', () => {
    const s = baseState();
    const a = redrawWatch(s);
    const b = redrawWatch({ ...s });
    expect(a).toHaveLength(b.length);
    // 同じ参照なら「変化なし」とし、中身が同じでも別のオブジェクトなら変化として扱う（store は
    // スライスを丸ごと差し替える設計なので、参照一致 == 値一致。store.ts の identity stability の
    // 記述と同じ方針）。
    expect(redrawWatchChanged(a, b)).toBe(false);
    expect(
      redrawWatchChanged(a, redrawWatch({ ...s, displayControl: { tag: 'display' } })),
    ).toBe(true);
  });
});

// G-12: 表示の設定で赤道・0 度・180 度の強調を外したら、描き直す。
describe('redrawWatch — グリッドの強調（増分 8E / G-12）', () => {
  it('強調の見え方が変われば再描画を要求する', () => {
    const before = baseState();
    const after: RedrawWatchInput = { ...before, gridEmphasisVisible: false };
    expect(redrawWatchChanged(redrawWatch(before), redrawWatch(after))).toBe(true);
  });
});
