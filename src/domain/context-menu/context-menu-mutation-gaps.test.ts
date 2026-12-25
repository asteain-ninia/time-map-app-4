// 右クリックメニュー組み立て・発火・無効理由の文の、比べ方の境目を固定する検査。
//
// 変異検査（比べ方・論理の置き換え）で、既存の検査では落ちなかった動きを
// 直接固定する: 所有者は定まるが種別が引けない頂点だけの対象では何も出さない、
// 集約地物には下位領域への印を出す、年の途中の時点では項目名と模型の両方に
// その言い方が載る、種別が引けない所有者や頂点の無い削除は発火しない、
// 印の向きと、印があるときのまとめて直す項目の発火、錨が既にある理由の文の
// 年の途中／年ちょうどの言い分け。

import { describe, expect, it } from 'vitest';

import { analyzeVertexContext, ownerLookupFromMap } from '../selection/index';
import { asFeatureId, asVertexId, type FeatureId, type VertexId } from '../ids';
import { FEATURE_KIND } from '../feature';

import {
  MENU_TOOL_KIND,
  axisEmphasisLookupFromSet,
  featureKindLookupFromMap,
  sharedLookupFromSet,
  FLOW_KIND,
} from './contracts';
import { DISABLE_REASON, MENU_ITEM_KIND, enabledItem } from './items';
import {
  MENU_TARGET_KIND,
  NO_MENU,
  composeContextMenu,
  type ComposeInput,
  type ContextMenuModel,
  type MenuTarget,
} from './compose';
import { DISPATCH_BLOCKED_KIND, dispatchMenuItem, isBlocked } from './dispatch';
import { disableReasonMessage } from './messages';

const fid = (s: string): FeatureId => asFeatureId(s);
const vid = (s: string): VertexId => asVertexId(s);
const POS = { x: 100, y: 200 };

function input(over: Partial<ComposeInput>): ComposeInput {
  return {
    activeFeature: null,
    vertexIds: new Set<VertexId>(),
    vertexContext: analyzeVertexContext(new Set(), ownerLookupFromMap(new Map())),
    hitVertexId: null,
    position: POS,
    toolKind: MENU_TOOL_KIND.Select,
    canEdit: true,
    featureKindLookup: featureKindLookupFromMap(new Map()),
    sharedLookup: sharedLookupFromSet(new Set()),
    emphasizedFeatureIds: new Set<FeatureId>(),
    axisEmphasisLookup: axisEmphasisLookupFromSet(new Set<FeatureId>()),
    ...over,
  };
}

function asMenu(result: ContextMenuModel | typeof NO_MENU): ContextMenuModel {
  if (result.kind !== 'menu') throw new Error('expected a menu');
  return result;
}

describe('composeContextMenu — 所有者は定まるが種別が引けない頂点だけの対象', () => {
  it('編集項目も表示制御も印も出さず、メニュー自体を出さない', () => {
    const vertexIds = new Set([vid('v1')]);
    const result = composeContextMenu(
      input({
        vertexIds,
        vertexContext: analyzeVertexContext(
          vertexIds,
          ownerLookupFromMap(new Map([[vid('v1'), fid('f1')]])),
        ),
        // f1 の種別は引けない（種類の表に無い）。
        featureKindLookup: featureKindLookupFromMap(new Map()),
        markedFeatureIds: new Set([fid('f1'), fid('f2')]),
      }),
    );
    expect(result).toBe(NO_MENU);
  });
});

describe('composeContextMenu — 集約地物の下位領域への印', () => {
  it('集約地物には「すべての下位領域を対象に追加」を出す', () => {
    const menu = asMenu(
      composeContextMenu(
        input({
          activeFeature: fid('agg'),
          featureKindLookup: featureKindLookupFromMap(
            new Map([[fid('agg'), FEATURE_KIND.Aggregate]]),
          ),
        }),
      ),
    );
    expect(menu.items.map((i) => i.kind)).toContain(MENU_ITEM_KIND.MarkSubtree);
  });

  it('末端の地物には出さない', () => {
    const menu = asMenu(
      composeContextMenu(
        input({
          activeFeature: fid('leaf'),
          featureKindLookup: featureKindLookupFromMap(
            new Map([[fid('leaf'), FEATURE_KIND.Leaf]]),
          ),
        }),
      ),
    );
    expect(menu.items.map((i) => i.kind)).not.toContain(MENU_ITEM_KIND.MarkSubtree);
  });
});

describe('composeContextMenu — 年の途中の時点の言い方', () => {
  const leafInput = (monthDay?: string): ComposeInput =>
    input({
      activeFeature: fid('leaf'),
      featureKindLookup: featureKindLookupFromMap(new Map([[fid('leaf'), FEATURE_KIND.Leaf]])),
      monthDay,
    });

  it('年の途中では項目名がその時点を言い、模型にもその言い方が載る', () => {
    const menu = asMenu(composeContextMenu(leafInput('1200年7月1日')));
    expect(menu.monthDay).toBe('1200年7月1日');
    const labels = new Map(menu.items.map((i) => [i.kind, i.label]));
    expect(labels.get(MENU_ITEM_KIND.CreateAnchorHere)).toBe('1200年7月1日に歴史の錨を作成');
    expect(labels.get(MENU_ITEM_KIND.EndHere)).toBe('1200年7月1日で終了する');
  });

  it('年ちょうどでは項目名は年の言い方で、模型に年の途中の言い方は載らない', () => {
    const menu = asMenu(composeContextMenu(leafInput(undefined)));
    expect('monthDay' in menu).toBe(false);
    const labels = new Map(menu.items.map((i) => [i.kind, i.label]));
    expect(labels.get(MENU_ITEM_KIND.CreateAnchorHere)).toBe('この年に歴史の錨を作成');
    expect(labels.get(MENU_ITEM_KIND.EndHere)).toBe('この年で終了する');
  });
});

function modelWith(target: MenuTarget, extra: Partial<ContextMenuModel> = {}): ContextMenuModel {
  return { kind: 'menu', target, position: POS, items: [], ...extra };
}

const vertexOnly = (over: Partial<Extract<MenuTarget, { kind: 'vertexOnly' }>>): MenuTarget => ({
  kind: MENU_TARGET_KIND.VertexOnly,
  ownerFeatureId: fid('f1'),
  ownerFeatureKind: FEATURE_KIND.Leaf,
  vertexIds: new Set([vid('v1')]),
  sharedVertexIds: new Set(),
  ...over,
});

describe('dispatchMenuItem — 対象が定まらない項目は発火しない', () => {
  it('所有者は定まるが種別が引けない対象では、地物全体の項目を止める', () => {
    const model = modelWith(vertexOnly({ ownerFeatureKind: null }), {
      items: [enabledItem(MENU_ITEM_KIND.EditProperties)],
    });
    const r = dispatchMenuItem(MENU_ITEM_KIND.EditProperties, model);
    expect(isBlocked(r)).toBe(true);
    if (isBlocked(r)) expect(r.blocked).toBe(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
  });

  it('頂点が1つも無い対象では「頂点を削除」を止める', () => {
    const model = modelWith(vertexOnly({ vertexIds: new Set() }), {
      items: [enabledItem(MENU_ITEM_KIND.DeleteVertex)],
    });
    const r = dispatchMenuItem(MENU_ITEM_KIND.DeleteVertex, model);
    expect(isBlocked(r)).toBe(true);
    if (isBlocked(r)) expect(r.blocked).toBe(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
  });

  it('所有者が定まらない対象では、頂点があっても「頂点を削除」を止める', () => {
    const model = modelWith(vertexOnly({ ownerFeatureId: null, ownerFeatureKind: null }), {
      items: [enabledItem(MENU_ITEM_KIND.DeleteVertex)],
    });
    const r = dispatchMenuItem(MENU_ITEM_KIND.DeleteVertex, model);
    expect(isBlocked(r)).toBe(true);
    if (isBlocked(r)) expect(r.blocked).toBe(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
  });
});

describe('dispatchMenuItem — 対象の印の向きと、まとめて直す項目', () => {
  const featureTarget: MenuTarget = {
    kind: MENU_TARGET_KIND.Feature,
    featureId: fid('a'),
    featureKind: FEATURE_KIND.Leaf,
    vertexIds: new Set(),
    sharedVertexIds: new Set(),
  };

  it('「対象に追加」は印を付け、「対象から除外」は印を外す向きで発火する', () => {
    const add = dispatchMenuItem(
      MENU_ITEM_KIND.MarkTarget,
      modelWith(featureTarget, { items: [enabledItem(MENU_ITEM_KIND.MarkTarget)] }),
    );
    expect(add).toEqual({ kind: FLOW_KIND.SetFeatureMark, featureId: fid('a'), marked: true });
    const remove = dispatchMenuItem(
      MENU_ITEM_KIND.UnmarkTarget,
      modelWith(featureTarget, { items: [enabledItem(MENU_ITEM_KIND.UnmarkTarget)] }),
    );
    expect(remove).toEqual({
      kind: FLOW_KIND.SetFeatureMark,
      featureId: fid('a'),
      marked: false,
    });
  });

  it('印があるとき、所属の一括変更と種別ラベルの一括設定はその印で発火する', () => {
    const marked = new Set([fid('a'), fid('b')]);
    const reparent = dispatchMenuItem(
      MENU_ITEM_KIND.ReparentMarked,
      modelWith(featureTarget, {
        items: [enabledItem(MENU_ITEM_KIND.ReparentMarked)],
        markedFeatureIds: marked,
      }),
    );
    expect(reparent).toEqual({ kind: FLOW_KIND.ReparentMarked, featureIds: marked });
    const bulk = dispatchMenuItem(
      MENU_ITEM_KIND.BulkKindLabel,
      modelWith(featureTarget, {
        items: [enabledItem(MENU_ITEM_KIND.BulkKindLabel)],
        markedFeatureIds: marked,
      }),
    );
    expect(bulk).toEqual({ kind: FLOW_KIND.BulkKindLabel, featureIds: marked });
  });

  it('印が無いときはどちらも止める', () => {
    for (const kind of [MENU_ITEM_KIND.ReparentMarked, MENU_ITEM_KIND.BulkKindLabel]) {
      const r = dispatchMenuItem(
        kind,
        modelWith(featureTarget, { items: [enabledItem(kind)], markedFeatureIds: new Set() }),
      );
      expect(isBlocked(r)).toBe(true);
      if (isBlocked(r)) expect(r.blocked).toBe(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
    }
  });
});

describe('disableReasonMessage — 錨が既にある理由の言い分け', () => {
  it('年の途中ではその時点を言い、年ちょうどでは年を言う', () => {
    expect(disableReasonMessage(DISABLE_REASON.AnchorAlreadyAtThisYear, '1200年7月1日')).toContain(
      '1200年7月1日',
    );
    const atYear = disableReasonMessage(DISABLE_REASON.AnchorAlreadyAtThisYear);
    expect(atYear).toContain('この年');
    expect(atYear).not.toContain('undefined');
  });

  it('ほかの理由では、年の途中の言い方があってもその理由の文を返す', () => {
    const msg = disableReasonMessage(DISABLE_REASON.MergeNeedsMoreTargets, '1200年7月1日');
    expect(msg).toContain('結合');
    expect(msg).not.toContain('1200年7月1日');
  });
});
