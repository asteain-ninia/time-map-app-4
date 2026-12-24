// 合体（結合）で消える地物が、合体した年より後の年に持つ直轄領（B345。バグ狩り 9 の新 2）。
//
// 2000 年に D を末端地物 C の下へ移す（C は 2000 年から集約地物になり、直轄領ができる）。その後、前の年 1200 に
// D と C を合体し、「合体した年で終わる」を選ぶ。直す前は、C は 1200 年で終わるのに C の直轄領が 2000 年から残り、
// データ整合性チェックと保存の前の確認が「上位領域が存在しない直轄領」と言った。直轄領は結果地物と 2000 年に
// 重なるので、競合解決のダイアログも出た。
//
// 決まり: 消える地物が居なくなる区間では、その地物の直轄領も一緒に無くす（「この年に終わったことにする」と同じ
// `cutDirectDomainWithin`）。区間の外（時間的飛び地を挟んで戻る年・再び現れる年）の直轄領は残す。
// 消える地物の下へ後の年に加わる、結ぶ対象でない下位領域は、その年から結果地物の下へ移る（所有者の答え 2026-12-11。
// B262）。結果地物が末端地物なら、その年から集約地物と（結果地物の形から作る）直轄領になる。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt, withEntrySnapshot } from '../anchor-series';
import { createBasicAttributes, createColorInfo, withName, type ColorInfo } from '../attributes';
import { createAnchorSnapshot } from '../anchor';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { parentExisting } from '../affiliation/decision';
import { anchorOf, fid, leafTile } from '../deletion/fixtures';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  withAttributes,
  withDirectDomainNamedByUser,
  type Feature,
} from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { MERGE_LATER_ANCHORS, parentNone, propertyNew, type MergeLaterAnchors } from '../merge/decision';
import { COLOR, makeIdPorts } from '../merge/fixtures';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { recordsLeftWithoutExistence } from '../hierarchy/fixtures-existence';
import { checkConsistency } from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { checkBeforeSave } from '../persistence/pre-save';
import { collectRawIds, effectiveStateAt } from '../promotion/materialize-over-time';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createMergeVertexReuseCheck } from '../vertex-reuse';
import { applyMergeProposal } from './apply-merge-proposal';
import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';

const CAL = getCalendar('gregorian');
const Y = timePointYear;

/** 最上位の四角 C・D・E（重ならない）。`cGap` を渡すと、C は 0 年から `end` 年まで居て、`back` 年から再び居る。 */
function base(cGap?: { readonly end: number; readonly back: number }): DomainProject {
  const tiles = (['C', 'D', 'E'] as const).map((id, i) => ({ id, tile: leafTile(id, i * 20, 0, 10, 10) }));
  const histories: FeatureHistory[] = tiles.map(({ id, tile }) => {
    const anchor = anchorOf(`anc-${id}-0`, [tile.feature], tile.vertices);
    if (id !== 'C' || cGap === undefined) {
      return { featureId: fid(id), series: { entries: [createAnchorEntry(anchor, Y(0), null)] } };
    }
    const back = anchorOf(`anc-${id}-${String(cGap.back)}`, [tile.feature], tile.vertices);
    return {
      featureId: fid(id),
      series: {
        entries: [createAnchorEntry(anchor, Y(0), Y(cGap.end)), createAnchorEntry(back, Y(cGap.back), null)],
      },
    };
  });
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
}

/** `year` に `targets` を既にある `parent` の下へ移す（所属変更。行き先が末端なら集約地物と直轄領に作り替わる）。 */
function reparent(root: DomainProject, year: number, targets: readonly string[], parent: string): DomainProject {
  const { features, store } = effectiveStateAt(root, Y(year), CAL);
  const r = buildAffiliationProposalForTargets(features, targets.map(fid), parentExisting(fid(parent)), {
    idState: createIdGeneratorState(),
    now: () => 0,
    reservedIds: collectRawIds(root),
    vertexStore: store,
  });
  if (r.status !== 'proposal') throw new Error(JSON.stringify(r).slice(0, 200));
  return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, Y(year)), CAL);
}

/** `year` に `targets` を合体し、結果地物を最上位に置く。 */
function merge(
  root: DomainProject,
  year: number,
  targets: readonly string[],
  laterAnchors: MergeLaterAnchors,
  color: ColorInfo = COLOR,
): { readonly after: DomainProject; readonly resultId: string } {
  const { features, store } = effectiveStateAt(root, Y(year), CAL);
  const built = buildMergeProposal({
    features,
    vertices: store,
    targetIds: targets.map(fid),
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('結んだ国', 0, 3000), color }),
    ids: makeIdPorts(),
    reusable: createMergeVertexReuseCheck(root.histories, Y(year), CAL),
    laterAnchors,
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built).slice(0, 200));
  return {
    after: applyMergeProposal(root, toMergeEditProposal(built.proposal, Y(year)), CAL),
    resultId: String(built.proposal.resultFeatureId),
  };
}

/** その年の `parent` の直轄領（`parent` の下の印のある末端地物）。無ければ undefined。 */
function directDomainAt(root: DomainProject, year: number, parent: string): Feature | undefined {
  return effectiveStateAt(root, Y(year), CAL).features.find(
    (f) => f.kind === FEATURE_KIND.Leaf && isDirectDomainLeaf(f) && f.parentId === fid(parent),
  );
}

/** 記録のどこかに印のある直轄領が載っているか。 */
function anyDirectDomainRecord(root: DomainProject): boolean {
  return root.histories.some((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(isDirectDomainLeaf)));
}

const problems = (root: DomainProject): string[] => [
  ...checkConsistency(root, CAL).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`),
  ...checkBeforeSave(root, CAL).map((p) => p.kind),
];

describe('合体で消える地物の後の年の直轄領（B345）', () => {
  it('後の年に集約地物になった地物を前の年に合体し「合体した年で終わる」を選ぶと、後の年の直轄領も無くなる', () => {
    const moved = reparent(base(), 2000, ['D'], 'C');
    expect(directDomainAt(moved, 2000, 'C')).toBeDefined();

    const { after, resultId } = merge(moved, 1200, ['D', 'C'], MERGE_LATER_ANCHORS.EndAtMerge);

    // 直轄領はどの年にも残らず、検査も保存の前の確認も何も言わない（結果地物と重なる相手も無いので、競合も出ない）。
    expect(anyDirectDomainRecord(after)).toBe(false);
    expect(problems(after)).toEqual([]);
    // 結果地物は 1200 年から 1 本の歴史の錨のまま続く（直轄領に削られた 2000 年の錨ができない）。
    const result = after.histories.find((h) => String(h.featureId) === resultId);
    expect(result?.series.entries.map((e) => e.start.year)).toEqual([1200]);
    expect(effectiveStateAt(after, Y(2000), CAL).features.map((f) => String(f.id)).sort()).toEqual(
      ['E', resultId].sort(),
    );
  });

  it('同じ年に、結ぶ対象でない下位領域が居れば、消える地物の直轄領を無くし、下位領域は結果地物の下へ移す（結果地物はその年から集約地物と直轄領）', () => {
    const moved = reparent(base(), 2000, ['D', 'E'], 'C');
    const cDirectDomainId = directDomainAt(moved, 2000, 'C')?.id;
    expect(cDirectDomainId).toBeDefined();
    const { after, resultId } = merge(moved, 1200, ['D', 'C'], MERGE_LATER_ANCHORS.EndAtMerge);

    expect(problems(after)).toEqual([]);
    // C の直轄領はどの年にも残らない。
    expect(after.histories.some((h) => h.featureId === cDirectDomainId)).toBe(false);
    // E は 2000 年から結果地物の下（それより前は最上位のまま）。
    const at = (year: number): readonly Feature[] => effectiveStateAt(after, Y(year), CAL).features;
    expect(at(1999).find((f) => f.id === fid('E'))?.parentId).toBeUndefined();
    expect(at(2000).find((f) => f.id === fid('E'))?.parentId).toBe(fid(resultId));
    // 結果地物は 1200 年から末端地物、2000 年から集約地物で、結果地物の形から作った直轄領と E を下位領域に持つ。
    expect(at(1999).find((f) => f.id === fid(resultId))?.kind).toBe(FEATURE_KIND.Leaf);
    const result = at(2000).find((f) => f.id === fid(resultId));
    const ownDirectDomain = directDomainAt(after, 2000, resultId);
    expect(ownDirectDomain).toBeDefined();
    expect(result?.kind === FEATURE_KIND.Aggregate ? [...result.childIds].map(String).sort() : []).toEqual(
      [String(ownDirectDomain?.id), 'E'].sort(),
    );
  });

  it('「後の年の錨の年から再び現れる」を選ぶと、C が戻る 2000 年からの直轄領は残る', () => {
    const moved = reparent(base(), 2000, ['D'], 'C');
    const { after } = merge(moved, 1200, ['D', 'C'], MERGE_LATER_ANCHORS.Reappear);

    expect(directDomainAt(after, 2000, 'C')).toBeDefined();
    expect(directDomainAt(after, 1500, 'C')).toBeUndefined();
    // 上位領域の居ない年に直轄領の記録を残さない（読み込みの検査は問 2 の段 Q2-3 から、この形を言わないので記録を見る）。
    expect(recordsLeftWithoutExistence(after.histories, CAL).map((r) => r.detail)).not.toContain('direct-domain-parent-absent');
  });

  it('時間的飛び地を挟んで戻る年の直轄領は残す（居なくなる区間の外）', () => {
    // C は 0〜1500 年と 2000 年から居る。2000 年に D を C の下へ移すと、C は 2000 年から集約地物と直轄領になる。
    const moved = reparent(base({ end: 1500, back: 2000 }), 2000, ['D'], 'C');
    expect(directDomainAt(moved, 2000, 'C')).toBeDefined();

    const { after } = merge(moved, 1200, ['D', 'C'], MERGE_LATER_ANCHORS.EndAtMerge);

    const cAt2000 = resolveAt(
      after.histories.find((h) => h.featureId === fid('C'))!.series,
      Y(2000),
      CAL,
    );
    expect(cAt2000.kind).toBe('present');
    expect(directDomainAt(after, 2000, 'C')).toBeDefined();
    // 上位領域の居ない年に直轄領の記録を残さない（読み込みの検査は問 2 の段 Q2-3 から、この形を言わないので記録を見る）。
    expect(recordsLeftWithoutExistence(after.histories, CAL).map((r) => r.detail)).not.toContain('direct-domain-parent-absent');
  });

  it('合体した年に消える地物の直轄領だったものは、結果地物の下へ移って残る', () => {
    // 1000 年に E を C の下へ移す（C は 1000 年から集約地物と直轄領）。1200 年に C と D を合体する。
    // 直轄領は結合した年の下位領域なので、引き継ぎで結果地物を指し、手順 2c に切られない（直す前も後も通る確かめ）。
    const moved = reparent(base(), 1000, ['E'], 'C');
    const dd = directDomainAt(moved, 1200, 'C');
    expect(dd).toBeDefined();

    const resultColor = createColorInfo(true, '#00f', '#0f0', '#000');
    const { after, resultId } = merge(moved, 1200, ['C', 'D'], MERGE_LATER_ANCHORS.EndAtMerge, resultColor);

    for (const year of [1200, 2000]) {
      const kept = effectiveStateAt(after, Y(year), CAL).features.find((f) => f.id === dd!.id);
      expect(kept?.parentId === undefined ? undefined : String(kept.parentId)).toBe(resultId);
      // B303: 移った直轄領の名前・色は、合体した年から結果地物に揃う（元の上位領域のまま残らない）。
      expect(kept?.attributes.name).toBe('結んだ国 直轄領');
      expect(kept?.color).toEqual(resultColor);
    }
    // 合体した年より前は元の上位領域の直轄領のまま（遡って揃えない）。
    const before = effectiveStateAt(after, Y(1100), CAL).features.find((f) => f.id === dd!.id);
    expect(before?.parentId).toBe(fid('C'));
    expect(before?.attributes.name).toBe('leaf-C 直轄領');
    expect(problems(after)).toEqual([]);
  });

  it('利用者が名前を付けた直轄領は、合体で結果地物の下へ移っても名前を守る（色は揃う）', () => {
    const moved = reparent(base(), 1000, ['E'], 'C');
    const dd = directDomainAt(moved, 1200, 'C');
    expect(dd).toBeDefined();
    // 右の欄で名前を付けた形（印つき）を記録へ直接置く。
    const named: DomainProject = {
      ...moved,
      histories: moved.histories.map((h) =>
        h.featureId !== dd!.id
          ? h
          : {
              featureId: h.featureId,
              series: {
                entries: h.series.entries.map((entry) =>
                  withEntrySnapshot(
                    entry,
                    createAnchorSnapshot(
                      entry.anchor.snapshot.features.map((f) =>
                        f.id === dd!.id
                          ? withDirectDomainNamedByUser(
                              withAttributes(f, withName(f.attributes, '私の直轄領')),
                              true,
                            )
                          : f,
                      ),
                      entry.anchor.snapshot.vertices,
                    ),
                  ),
                ),
              },
            },
      ),
    };

    const resultColor = createColorInfo(true, '#00f', '#0f0', '#000');
    const { after, resultId } = merge(named, 1200, ['C', 'D'], MERGE_LATER_ANCHORS.EndAtMerge, resultColor);

    const kept = effectiveStateAt(after, Y(1200), CAL).features.find((f) => f.id === dd!.id);
    expect(kept?.parentId === undefined ? undefined : String(kept.parentId)).toBe(resultId);
    expect(kept?.attributes.name).toBe('私の直轄領');
    expect(kept?.color).toEqual(resultColor);
    expect(problems(after)).toEqual([]);
  });
});
