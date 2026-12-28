// 変異検査で見つけた穴: 片方の座標だけが動く操作と、矩形選択の置き換え条件。

import { describe, expect, it } from 'vitest';

import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/serialize';
import { EMPTY_HIT, vertexHit, type HitResult } from './contracts';
import { coord, fid, vid, vidSet } from './fixtures';
import {
  SELECTION_EVENT,
  reduceSelection,
  type RectangleResolver,
  type SelectionEvent,
} from './reducer';
import { createCommandResult } from '../command/result';
import type { DomainId } from '../ids';
import { pruneSelectionRenames } from './selection-renames';
import {
  reresolveAfterStructureChange,
  revalidateForTimeMove,
  type ExistenceAtTime,
} from './reresolve';
import { EMPTY_SELECTION, withActiveFeature, withVertexSet, type SelectionState } from './state';

function down(at: ReturnType<typeof coord>, hit: HitResult, shiftHeld = false): SelectionEvent {
  return { kind: SELECTION_EVENT.PointerDown, at, hit, shiftHeld };
}
function up(at: ReturnType<typeof coord>): SelectionEvent {
  return { kind: SELECTION_EVENT.PointerUp, at };
}

describe('片方の座標だけが動いてもクリックではない', () => {
  const multi = withVertexSet(EMPTY_SELECTION, fid('A'), vidSet('A-v0', 'A-v1', 'A-v2'));

  it.each([
    ['経度だけ', coord(3, 0)],
    ['緯度だけ', coord(0, 4)],
  ])('選択済み頂点を%s動かして離すと集合はそのまま', (_label, at) => {
    let r: SelectionState = reduceSelection(
      multi,
      down(coord(0, 0), vertexHit(fid('A'), vid('A-v0'))),
    );
    r = reduceSelection(r, up(at));
    expect(r.vertexIds).toEqual(vidSet('A-v0', 'A-v1', 'A-v2'));
    expect(r.vertexOwner).toBe(fid('A'));
  });

  it.each([
    ['経度だけ', coord(10, 0)],
    ['緯度だけ', coord(0, 10)],
  ])('矩形を%s広げて離すと中の頂点を選ぶ（空クリックで消えない）', (_label, at) => {
    const resolver: RectangleResolver = {
      verticesInRectangle: () => ({ ownerFeatureId: fid('A'), vertexIds: vidSet('A-v1') }),
    };
    let r = reduceSelection(multi, down(coord(0, 0), EMPTY_HIT));
    r = reduceSelection(r, up(at), { rectangle: resolver });
    expect(r.vertexIds).toEqual(vidSet('A-v1'));
    expect(r.vertexOwner).toBe(fid('A'));
  });
});

describe('矩形選択で足すのは Shift かつ同じ持ち主のときだけ', () => {
  const start = withVertexSet(EMPTY_SELECTION, fid('A'), vidSet('A-v0'));

  it('Shift なしで同じ持ち主の矩形を選ぶと置き換える', () => {
    const resolver: RectangleResolver = {
      verticesInRectangle: () => ({ ownerFeatureId: fid('A'), vertexIds: vidSet('A-v2') }),
    };
    let r = reduceSelection(start, down(coord(0, 0), EMPTY_HIT));
    r = reduceSelection(r, up(coord(10, 10)), { rectangle: resolver });
    expect(r.vertexIds).toEqual(vidSet('A-v2'));
    expect(r.vertexOwner).toBe(fid('A'));
  });

  it('Shift ありでも持ち主が違う矩形を選ぶと置き換える', () => {
    const resolver: RectangleResolver = {
      verticesInRectangle: () => ({ ownerFeatureId: fid('B'), vertexIds: vidSet('B-v0') }),
    };
    let r = reduceSelection(start, down(coord(0, 0), EMPTY_HIT, true));
    r = reduceSelection(r, up(coord(10, 10)), { rectangle: resolver });
    expect(r.vertexIds).toEqual(vidSet('B-v0'));
    expect(r.vertexOwner).toBe(fid('B'));
  });
});

describe('選択用の書き置きが無い根はそのまま返す', () => {
  const root: DomainProject = {
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    histories: [],
    uiSettings: DEFAULT_UI_SETTINGS,
  };

  it('selectionRenames が無い', () => {
    expect(pruneSelectionRenames(root)).toBe(root);
  });

  it('selectionRenames が空', () => {
    const empty = { ...root, selectionRenames: [] };
    expect(pruneSelectionRenames(empty)).toBe(empty);
  });
});

describe('構造が変わったあとの選択の付け直し', () => {
  const dom = (...ids: DomainId[]): Set<DomainId> => new Set(ids);

  it('別の地物が消えても、選んでいる地物は保つ', () => {
    const state = withActiveFeature(EMPTY_SELECTION, fid('A'));
    const result = createCommandResult({ deleted: dom(fid('B')), survived: dom(fid('A')) });
    expect(reresolveAfterStructureChange(state, result).activeFeature).toBe(fid('A'));
  });

  it('次の選択先の頂点がどれも残らなければ、今の頂点選択を保つ', () => {
    const state = withVertexSet(EMPTY_SELECTION, fid('A'), vidSet('A-v0'));
    const result = createCommandResult({
      deleted: dom(vid('C-v0')),
      survived: dom(fid('A'), vid('A-v0'), fid('C')),
    });
    const next = reresolveAfterStructureChange(state, result, {
      vertexSelection: { ownerFeatureId: fid('C'), vertexIds: vidSet('C-v0') },
    });
    expect(next.vertexOwner).toBe(fid('A'));
    expect(next.vertexIds).toEqual(vidSet('A-v0'));
  });
});

describe('年を動かしたときの頂点の付け直し', () => {
  it('対応先の番号が移動先の年に居なければ選ばない', () => {
    const state = withVertexSet(EMPTY_SELECTION, fid('A'), vidSet('A-c'));
    const existence: ExistenceAtTime<number> = {
      featureExistsAt: () => true,
      vertexExistsAt: () => false,
      sameCornerVertexId: () => vid('A-c-moved'),
    };
    const moved = revalidateForTimeMove(state, 2000, existence, 1000);
    expect(moved.vertexIds.size).toBe(0);
  });

  it('境で証明できた対応先があれば、両端の対応よりそちらを選ぶ', () => {
    const state = withVertexSet(EMPTY_SELECTION, fid('A'), vidSet('a'));
    const existence: ExistenceAtTime<number> = {
      featureExistsAt: () => true,
      vertexExistsAt: (_owner, id) => id === vid('x') || id === vid('y'),
      confirmedCornerForTimeMove: () => vid('x'),
      sameCornerVertexId: () => vid('y'),
    };
    expect(revalidateForTimeMove(state, 2000, existence, 1000).vertexIds).toEqual(vidSet('x'));
  });
});
