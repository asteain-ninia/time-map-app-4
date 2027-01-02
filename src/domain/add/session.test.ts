import { describe, expect, it } from 'vitest';

import { asFeatureId, type FeatureId } from '../ids';

import {
  ADD_TOOL_KIND,
  parentSelectableFor,
  PARENT_SELECTION_KIND,
  PARENT_TOP_LEVEL,
  PARENT_UNSET,
  UNDO_RESULT,
  canConfirm,
  terminalAroundAll,
  minVerticesFor,
  parentSelection,
  placeVertex,
  resetSession,
  revalidateParent,
  setGridSnap,
  setParentSelection,
  startSession,
  undoVertex,
  updatePreview,
  clearPreview,
} from './session';

const C = (lon: number, lat: number) => ({ lon, lat });

describe('startSession (教訓 5.2 開始時クリア)', () => {
  it('creates an empty session for the tool, no vertices/preview, parent unset', () => {
    const s = startSession(ADD_TOOL_KIND.Line);
    expect(s.tool).toBe(ADD_TOOL_KIND.Line);
    expect(s.vertices).toEqual([]);
    expect(s.preview).toBeNull();
    expect(s.gridSnap).toBe(false);
    expect(s.parent).toEqual(PARENT_UNSET);
  });

  it('carries the grid-snap preference forward', () => {
    expect(startSession(ADD_TOOL_KIND.Face, true).gridSnap).toBe(true);
  });
});

describe('minVerticesFor (FR-76)', () => {
  it('point=1 line=2 face=3', () => {
    expect(minVerticesFor(ADD_TOOL_KIND.Point)).toBe(1);
    expect(minVerticesFor(ADD_TOOL_KIND.Line)).toBe(2);
    expect(minVerticesFor(ADD_TOOL_KIND.Face)).toBe(3);
  });
});

describe('placeVertex', () => {
  it('appends in click order for line/face', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(1, 0));
    s = placeVertex(s, C(1, 1));
    expect(s.vertices.map((v) => v.coordinate)).toEqual([C(0, 0), C(1, 0), C(1, 1)]);
  });

  it('a point holds at most one vertex (re-click relocates)', () => {
    let s = startSession(ADD_TOOL_KIND.Point);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(5, 5));
    expect(s.vertices).toHaveLength(1);
    expect(s.vertices[0]?.coordinate).toEqual(C(5, 5));
  });

  it('records a shared-vertex candidate when provided (FR-30〜33)', () => {
    const fid = asFeatureId('f1');
    let s = startSession(ADD_TOOL_KIND.Line);
    s = placeVertex(s, C(0, 0), fid);
    expect(s.vertices[0]?.sharedCandidateId).toBe(fid);
  });
});

describe('updatePreview', () => {
  it('sets the cursor-follow preview point', () => {
    const s = updatePreview(startSession(ADD_TOOL_KIND.Line), C(2, 3));
    expect(s.preview).toEqual(C(2, 3));
  });
});

describe('clearPreview', () => {
  it('カーソルを追う点と吸着の予告を捨て、置いた頂点は残す', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = updatePreview(s, C(2, 3), { coordinate: C(2, 3), sharedCandidateId: asFeatureId('f1') });
    const cleared = clearPreview(s);
    expect(cleared.preview).toBeNull();
    expect(cleared.previewSnap).toBeNull();
    expect(cleared.vertices).toEqual(s.vertices);
  });
});

describe('undoVertex (FR-78 / 注意点: 0頂点での取消)', () => {
  it('removes the last vertex one at a time', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(1, 0));
    const r = undoVertex(s);
    expect(r.kind).toBe(UNDO_RESULT.Removed);
    if (r.kind === UNDO_RESULT.Removed) {
      expect(r.session.vertices).toHaveLength(1);
    }
  });

  it('cancels the add when undoing at 0 vertices (defined behavior)', () => {
    const s = startSession(ADD_TOOL_KIND.Line);
    expect(undoVertex(s).kind).toBe(UNDO_RESULT.Cancelled);
  });
});

describe('resetSession (教訓 5.2 全経路で破棄)', () => {
  it('discards the session entirely (returns null)', () => {
    expect(resetSession()).toBeNull();
  });
});

describe('grid snap toggle (FR-78)', () => {
  it('toggles the draft flag', () => {
    const s = setGridSnap(startSession(ADD_TOOL_KIND.Point), true);
    expect(s.gridSnap).toBe(true);
  });
});

describe('parent selection (FR-77 / FR-39, 教訓 5.18)', () => {
  it('unset / top-level / chosen-parent are three distinct states', () => {
    const fid = asFeatureId('p1');
    expect(PARENT_UNSET.kind).toBe(PARENT_SELECTION_KIND.Unset);
    expect(PARENT_TOP_LEVEL.kind).toBe(PARENT_SELECTION_KIND.TopLevel);
    expect(parentSelection(fid)).toEqual({
      kind: PARENT_SELECTION_KIND.Parent,
      parentId: fid,
    });
  });

  it('setParentSelection stores the choice', () => {
    const fid = asFeatureId('p1');
    const s = setParentSelection(startSession(ADD_TOOL_KIND.Face), parentSelection(fid));
    expect(s.parent).toEqual(parentSelection(fid));
  });

  it('revalidateParent clears an ineligible chosen parent (教訓 5.5)', () => {
    const fid = asFeatureId('p1');
    const s = setParentSelection(startSession(ADD_TOOL_KIND.Face), parentSelection(fid));
    const cleared = revalidateParent(s, new Set([asFeatureId('other')]));
    expect(cleared.parent).toEqual(PARENT_UNSET);
  });

  it('revalidateParent keeps an eligible chosen parent', () => {
    const fid = asFeatureId('p1');
    const s = setParentSelection(startSession(ADD_TOOL_KIND.Face), parentSelection(fid));
    const kept = revalidateParent(s, new Set([fid]));
    expect(kept.parent).toEqual(parentSelection(fid));
  });

  it('revalidateParent leaves unset / top-level untouched', () => {
    const u = startSession(ADD_TOOL_KIND.Face);
    expect(revalidateParent(u, new Set()).parent).toEqual(PARENT_UNSET);
    const t = setParentSelection(u, PARENT_TOP_LEVEL);
    expect(revalidateParent(t, new Set()).parent).toEqual(PARENT_TOP_LEVEL);
  });
});

describe('canConfirm (FR-76 完了可否)', () => {
  it('point needs 1, line 2, face 3', () => {
    let p = startSession(ADD_TOOL_KIND.Point);
    expect(canConfirm(p)).toBe(false);
    p = placeVertex(p, C(0, 0));
    expect(canConfirm(p)).toBe(true);

    let l = startSession(ADD_TOOL_KIND.Line);
    l = placeVertex(l, C(0, 0));
    expect(canConfirm(l)).toBe(false);
    l = placeVertex(l, C(1, 0));
    expect(canConfirm(l)).toBe(true);

    let f = startSession(ADD_TOOL_KIND.Face);
    f = placeVertex(f, C(0, 0));
    f = placeVertex(f, C(1, 0));
    expect(canConfirm(f)).toBe(false);
    f = placeVertex(f, C(1, 1));
    expect(canConfirm(f)).toBe(true);
  });
});

// --- 入れ子の見分け（FR-29 の但し書き）--------------------
// 置いた頂点の全部が、同じ末端地物の内側か境界の上にあれば、その中に入れ子の面を描いているとみなす。
// 頂点には触れている末端地物の全部を持たせるので、隣り合う国の境の上の頂点は両方の国に数える（B725）。

describe('terminalAroundAll（入れ子の見分け。FR-29 の但し書き）', () => {
  const [A, B, D] = ['f-a', 'f-b', 'f-d'].map(asFeatureId) as [FeatureId, FeatureId, FeatureId];
  /** 頂点ごとに触れている末端地物を与えて、次の点が `next` に触れるときの期待する結果。 */
  const around = (placed: readonly (readonly FeatureId[])[], next: readonly FeatureId[]) =>
    terminalAroundAll(
      placed.reduce((s, ids, i) => placeVertex(s, C(i, 0), null, null, ids), startSession(ADD_TOOL_KIND.Face)),
      next.map((featureId) => ({ featureId })),
    )?.featureId;

  it.each([
    ['頂点が 1 つも無ければ、次の点が触れている先頭のもの', [], [B, A], B],
    ['全部の頂点が触れているもの', [[A], [A]], [A], A],
    ['境の上の頂点は、両方の国に数える（A の中へ）', [[A, B]], [A], A],
    ['境の上の頂点は、両方の国に数える（B の中へ）', [[A, B]], [B], B],
    ['境の上の頂点が後でも同じ', [[B], [A, B]], [B], B],
    ['共通するものが先頭でなくても見つける', [[A]], [B, A], A],
    ['どの面にも触れていない頂点があれば、無い', [[], [A]], [A], undefined],
    ['A の中 → 境の上 → B の中は、無い', [[A], [A, B]], [B], undefined],
    ['2 つずつは共通しても、全部に共通するものが無ければ、無い', [[A, B], [B, D]], [A, D], undefined],
    ['次の点がどこにも触れていなければ、無い', [[A]], [], undefined],
  ] as [string, FeatureId[][], FeatureId[], FeatureId | undefined][])('%s', (_, placed, next, expected) => {
    expect(around(placed, next)).toBe(expected);
  });

  it('頂点を 1 つ戻すと、残りの頂点だけで決める', () => {
    const s = [[A, B], [A]].reduce((x, ids, i) => placeVertex(x, C(i, 0), null, null, ids), startSession(ADD_TOOL_KIND.Face));
    const undone = undoVertex(s);
    if (undone.kind !== UNDO_RESULT.Removed) throw new Error('戻せない');
    expect(terminalAroundAll(s, [{ featureId: B }])).toBeUndefined();
    expect(terminalAroundAll(undone.session, [{ featureId: B }])).toEqual({ featureId: B });
  });
});

describe('parentSelectableFor（2026-09-06、2 回目の手直しの調査 8）', () => {
  // 上位領域を選ぶのは面だけ。この述語がなかったころ、素性欄は面のときしか上位領域の欄を
  // 出さないのに、**既定の上位領域を決める処理は全部のツールで実行されて**いた。そのため、点を 1 つ
  // 打つだけで「その点が落ちた面」が黙って親になり、開き直すと親の面が「末端なのに子を持つ」で修復
  // ダイアログを出した。
  it('面だけが上位領域を選ぶ（点・線は選ばない）', () => {
    expect(parentSelectableFor(ADD_TOOL_KIND.Face)).toBe(true);
    expect(parentSelectableFor(ADD_TOOL_KIND.Point)).toBe(false);
    expect(parentSelectableFor(ADD_TOOL_KIND.Line)).toBe(false);
  });
});
