// 「利用者が所属変更で最上位にした」印（`topLevelByUser`。B184 / 所有者の答え 2026-11-08「よくある」）。
//
// 固定すること:
//   1. 印を立てるのは `withChosenParentId(f, undefined)`（所属変更の「最上位へ」）だけ。帳簿の経路
//      （`withParentId(f, undefined)`: 上位領域が終わった・消えた・居ない年に外す）は立てない。
//   2. 上位領域を持つ記録には存在できない: 親を書けば落ち、親と一緒に渡されても落ちる。
//   3. 地物の同一性を保つ作り直し（末端→集約、`commonOptionalOf`）は印を運ぶ。
//   4. 印は保存→読み込みを往復し、印の無い保存形は印なしとして読める（版は上げない）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import {
  commonOptionalOf,
  createAggregateFeature,
  createLeafFeature,
  isTopLevel,
  isTopLevelByUser,
  toShapelessAggregate,
  withChosenParentId,
  withParentId,
} from '../feature';
import { asFeatureId } from '../ids';
import { parseManifest, PARSE_OUTCOME } from '../persistence';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory, squareLeaf } from '../persistence/fixtures';
import { projectsEqual, serialize, type DomainProject } from '../persistence/serialize';
// deserialize は persistence の内側専用（R8）。このテストが自分で書き出した保存形を読むときだけ使う。
// eslint-disable-next-line no-restricted-imports
import { deserialize } from '../persistence/serialize';
import { createShape } from '../ring';
import { createVertexStore } from '../vertex';

const COLOR = createColorInfo(true, '#111', '#222', '#333');
const P = asFeatureId('P');

describe('利用者が最上位にした印（topLevelByUser）', () => {
  it('所属変更の「最上位へ」だけが印を立て、帳簿の経路（上位領域が終わったので外す）は立てない', () => {
    const under = squareLeaf('S', '州', 0, 0).feature;
    const withParent = withParentId(under, P);
    expect(withParent.parentId).toBe(P);

    const chosen = withChosenParentId(withParent, undefined);
    expect(isTopLevel(chosen)).toBe(true);
    expect(isTopLevelByUser(chosen)).toBe(true);

    const bookkeeping = withParentId(withParent, undefined);
    expect(isTopLevel(bookkeeping)).toBe(true);
    expect(isTopLevelByUser(bookkeeping)).toBe(false);
    expect('topLevelByUser' in bookkeeping).toBe(false);
  });

  it('上位領域を書けば印は落ちる（所属変更で上位領域を選んだ・終わりを外して戻した）', () => {
    const chosen = withChosenParentId(squareLeaf('S', '州', 0, 0).feature, undefined);
    const back = withParentId(chosen, P);
    expect(back.parentId).toBe(P);
    expect(isTopLevelByUser(back)).toBe(false);
    expect('topLevelByUser' in back).toBe(false);
    const backChosen = withChosenParentId(chosen, P);
    expect('topLevelByUser' in backChosen).toBe(false);
  });

  it('親と一緒に渡されても立たない（最上位でない記録に「なぜ最上位か」は無い）', () => {
    const leaf = createLeafFeature(asFeatureId('S'), createBasicAttributes('州', 0, 100), COLOR, createShape(), {
      parentId: P,
      topLevelByUser: true,
    });
    expect(leaf.parentId).toBe(P);
    expect('topLevelByUser' in leaf).toBe(false);
    const agg = createAggregateFeature(asFeatureId('A'), createBasicAttributes('連邦', 0, 100), COLOR, {
      parentId: P,
      topLevelByUser: true,
    });
    expect('topLevelByUser' in agg).toBe(false);
  });

  it('集約地物にも立つ（連邦を最上位へ）。末端→集約の作り直しと commonOptionalOf は印を運ぶ', () => {
    const agg = createAggregateFeature(asFeatureId('A'), createBasicAttributes('連邦', 0, 100), COLOR, {
      topLevelByUser: true,
    });
    expect(isTopLevelByUser(agg)).toBe(true);
    const chosen = withChosenParentId(squareLeaf('S', '州', 0, 0).feature, undefined);
    expect(commonOptionalOf(chosen).topLevelByUser).toBe(true);
    expect(isTopLevelByUser(toShapelessAggregate(chosen))).toBe(true);
    // 分け残しの印と一緒に運んでも、集約では分け残しの印だけが落ちる。
    const dd = createLeafFeature(asFeatureId('D'), createBasicAttributes('分け残し', 0, 100), COLOR, createShape(), {
      directDomain: true,
      topLevelByUser: true,
    });
    const asAgg = toShapelessAggregate(dd);
    expect('directDomain' in asAgg).toBe(false);
    expect(isTopLevelByUser(asAgg)).toBe(true);
  });

  it('印は保存→読み込みを往復し、印の無い保存形は印なしとして読める', () => {
    const s = squareLeaf('S', '州', 0, 0);
    const chosen = withChosenParentId(s.feature, undefined);
    const project: DomainProject = {
      histories: [singleAnchorHistory('S', [chosen], createVertexStore(s.vertices))],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const manifest = JSON.parse(JSON.stringify(serialize(project))) as { histories: { entries: { anchor: { snapshot: { features: Record<string, unknown>[] } } }[] }[] };
    const parsed = parseManifest(manifest);
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) return;
    const persisted = parsed.manifest.histories[0]!.entries[0]!.anchor.snapshot.features[0]!;
    expect(persisted).toMatchObject({ topLevelByUser: true });
    const loaded = deserialize(parsed.manifest).histories[0]!.series.entries[0]!.anchor.snapshot.features[0]!;
    expect(isTopLevelByUser(loaded)).toBe(true);
    expect(projectsEqual(deserialize(parsed.manifest), project)).toBe(true);

    // 鍵が無ければ印なし。
    const feature = manifest.histories[0]!.entries[0]!.anchor.snapshot.features[0]!;
    delete feature['topLevelByUser'];
    const parsedOld = parseManifest(manifest);
    expect(parsedOld.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsedOld.outcome !== PARSE_OUTCOME.Ok) return;
    const loadedOld = deserialize(parsedOld.manifest).histories[0]!.series.entries[0]!.anchor.snapshot.features[0]!;
    expect(isTopLevel(loadedOld)).toBe(true);
    expect(isTopLevelByUser(loadedOld)).toBe(false);
    // 印なしの保存形は往復の同一性で印ありと区別される（落としても気づけない形にしない）。
    expect(projectsEqual(deserialize(parsedOld.manifest), project)).toBe(false);
  });
});
