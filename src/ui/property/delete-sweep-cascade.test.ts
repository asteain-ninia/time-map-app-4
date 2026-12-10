// 全部の年から削除の後始末と、区間を切った後に歴史を落とす判定（バグ狩り hunt7a の F8。B270）。
//
// F8: 国 Q（州 E・F）で E を隣の B と合体（結合）し、F を全部の年から削除すると、Q は下位領域を失う年から消えるが、
//     削除の掃除はその年の歴史の錨から Q を外すだけで、中身の無い錨を Q の歴史に残していた。続けて E の歴史の錨を
//     削除して Q の残りを切ると、区間を切った後に歴史を落とす判定が「錨が 0 本」で見ていたので、中身の無い錨だけの
//     歴史が残り、保存の前の確認が「持ち主の居ない歴史」として保存を止めていた。
//     - 削除の掃除は、形を無くす・所属変更・合体（結合）で下位領域を全て失う上位領域と同じく、前の錨に終わりを打つ。
//     - 区間を切った後に歴史を落とす所（存続期間の編集の連鎖・直轄領の切り・所属変更と合体の上位領域の切り・合体で
//       消える地物の切り）は、持ち主の載る錨が残るかで判定する（`editing/ownerless-history.ts`）。
//
// 操作は画面と同じ道（提案 → 本物の束ね、削除は `createDeleteFeatureCommandForRoot`、存続期間の欄は
// `createLiveIntervalBinding`、形を無くすは頂点の削除の計画）で確定し、読み込みの検査と保存の前の確認を見る。
//
//   npx vitest run src/ui/property/delete-sweep-cascade.test.ts

import { describe, expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { planAffiliationTargets } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes } from '../../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import { FEATURE_KIND, withAttributes, type Feature } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { buildMergeProposal, MERGE_STATUS, toMergeEditProposal, type MergeIdPorts } from '../../domain/merge/index';
import { MERGE_LATER_ANCHORS, PROPERTY_DECISION } from '../../domain/merge/decision';
import {
  checkConsistency,
  INCONSISTENCY,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import {
  createDeleteFeatureCommandForRoot,
  createLiveAffiliationBinding,
  createLiveEditBinding,
  createLiveIntervalBinding,
  createLiveMergeBinding,
  createVertexDeleteBinding,
} from '../consistency-binding';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { buildVertexDeletePlan } from '../vertex-delete';

import { buildDeleteAnchorIntent, buildEndHereIntent, endHereTargetOf } from './interval-edit';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

// --- 道具 ---------------------------------------------------------------------------

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function own(
  id: string,
  records: ReadonlyArray<readonly [number, readonly Feature[], readonly Vertex[], number?]>,
): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, features, vertices, end]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), end === undefined ? null : Y(end)),
      ),
    },
  };
}

/** 最上位の面 A〜F（形を持つ末端地物。10 度角、3 × 2。隣と角の頂点を共有する）。 */
function flat(): DomainProject {
  const tiles: ReturnType<typeof leafTile>[] = [];
  return project(
    ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => {
      const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10, undefined, tiles);
      tiles.push(t);
      return own(id, [[0, [t.feature], t.vertices]]);
    }),
  );
}

function incons(root: DomainProject, exceptPlacement = false): string[] {
  return checkConsistency(root, calendar)
    .inconsistencies.filter((i) => !exceptPlacement || i.kind !== INCONSISTENCY.RecordOutsideOwnSeries)
    .map((i) => `${i.detail ?? ''}:${i.featureIds.map(String).join(',')}@${i.atTime == null ? '-' : String(i.atTime.year)}`);
}

function preSave(root: DomainProject): string[] {
  return checkBeforeSave(root, calendar).map((p) => `${p.kind}:${String(p.featureId)}${p.atTime ? `@${String(p.atTime.year)}` : ''}`);
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

/** 確定の後の確かめ: 読み込みの検査・保存の前の確認が何も言わず、保存して開き直しても同じ。 */
function expectSaves(root: DomainProject): void {
  expect(incons(root)).toEqual([]);
  expect(preSave(root)).toEqual([]);
  expect(incons(reopen(root))).toEqual([]);
}

/**
 * 居候の形そのものを題にする材料（確定の前）の確かめ: 読み込みの検査は置き場の行（B58）だけを言い、ほかは何も言わない。
 * 保存の前の確認は何も言わず、保存して開き直しても同じ。
 */
function expectSavesAsGuestForm(root: DomainProject): void {
  expect(checkConsistency(root, calendar).inconsistencies.some((i) => i.kind === INCONSISTENCY.RecordOutsideOwnSeries)).toBe(true);
  expect(incons(root, true)).toEqual([]);
  expect(preSave(root)).toEqual([]);
  expect(incons(reopen(root), true)).toEqual([]);
}

/** 歴史の錨の並び（開始-終わり{載っている地物}）。歴史が無ければ undefined。 */
function seriesOf(root: DomainProject, id: string): string | undefined {
  const h = root.histories.find((x) => x.featureId === fid(id));
  return h?.series.entries
    .map((e) => `${String(e.start.year)}${e.end === null ? '' : `-${String(e.end.year)}`}{${e.anchor.snapshot.features.map((f) => String(f.id)).join(',')}}`)
    .join(' ');
}

function nameId(root: DomainProject, year: number, name: string): string {
  const f = featuresAt(root, Y(year)).find((x) => x.attributes.name === name);
  if (f === undefined) throw new Error(`${name} が ${String(year)} 年に居ない`);
  return String(f.id);
}

function committed(res: { status: string; state?: DomainProject }): DomainProject {
  if (res.status !== PROCESS_STATUS.Committed || res.state === undefined) {
    throw new Error(`確定しなかった: ${JSON.stringify(res).slice(0, 300)}`);
  }
  return res.state;
}

let seq = 0;
const access = (root: DomainProject, p: string) => {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  };
};

/** 所属変更（画面と同じく対象を末端へ畳む）。 */
function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision, name?: string): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const plan = planAffiliationTargets(features, targets.map(fid));
  const r = buildAffiliationProposalForTargets(features, plan.leafIds, decision, {
    idState: createIdGeneratorState(),
    now: () => 1,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, t),
    ...(name === undefined ? {} : { directDomainNameOverride: name }),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r).slice(0, 300)}`);
  const res = createLiveAffiliationBinding(access(root, `r${String((seq += 1))}`)).startProcess(toAffiliationEditProposal(r.proposal, t));
  return committed(res as Parameters<typeof committed>[0]);
}

/** 合体（結合）。後の年の錨は `later` で選ぶ（既定は「合体の年に終わる」）。 */
function merge(root: DomainProject, year: number, targets: readonly string[], later: 'end' | 'reappear' = 'end'): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const p = `m${String((seq += 1))}`;
  let n = 0;
  const ids: MergeIdPorts = {
    nextFeatureId: () => asFeatureId(`${p}R${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  };
  const m = buildMergeProposal({
    features,
    vertices: verticesAt(root, t),
    targetIds: targets.map(fid),
    parentDecision: parentNone,
    propertyDecision: { kind: PROPERTY_DECISION.New, properties: { attributes: createBasicAttributes(`${p}R`, 0, 1), color: features[0]!.color } },
    ids,
    reusable: createVertexReuseCheck(root.histories, t, calendar),
    laterAnchors: later === 'reappear' ? MERGE_LATER_ANCHORS.Reappear : MERGE_LATER_ANCHORS.EndAtMerge,
  });
  if (m.status !== MERGE_STATUS.Proposal) throw new Error(`合体の提案が断られた: ${JSON.stringify(m).slice(0, 300)}`);
  const res = createLiveMergeBinding(access(root, p)).startProcess(toMergeEditProposal(m.proposal, t));
  return committed(res as Parameters<typeof committed>[0]);
}

/** 右の欄で名前を変えて保存する（その年に歴史の錨ができる）。 */
function rename(root: DomainProject, id: string, year: number, name: string): DomainProject {
  const f = featureByIdAt(root, Y(year), fid(id));
  if (f === undefined) throw new Error(`${id} が ${String(year)} 年に居ない`);
  const next = withAttributes(f, createBasicAttributes(name, f.attributes.startYear, f.attributes.endYear));
  const res = createLiveEditBinding(access(root, `n${String((seq += 1))}`), UI_COMMAND_LABEL.EditName).startProcess(
    createEditProposal(fid(id), Y(year), { feature: next, vertices: [] }),
  );
  return committed(res as Parameters<typeof committed>[0]);
}

/** 全部の年から削除。 */
function del(root: DomainProject, id: string): DomainProject {
  const cmd = createDeleteFeatureCommandForRoot(root, fid(id));
  if (cmd === null) throw new Error(`${id} はどこにも居ない`);
  return cmd.execute(root).state;
}

/** 頂点の削除で形を無くす（画面と同じ計画。地物ごと消える計画でなければ投げる）。 */
function vanish(root: DomainProject, id: string, year: number): DomainProject {
  const t = Y(year);
  const f = featureByIdAt(root, t, fid(id));
  if (f === undefined || f.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} は ${String(year)} 年に形を持たない`);
  const ring = f.shape.rings[0]!;
  const plan = buildVertexDeletePlan(
    { getRoot: () => root, getTime: () => t },
    { ownerFeatureId: fid(id), vertexIds: new Set(ring.vertexIds.slice(0, Math.max(1, ring.vertexIds.length - 2))) },
  );
  if (plan === null || plan.kind !== 'delete-feature') throw new Error(`形を無くす計画にならない: ${plan?.kind ?? 'null'}`);
  const res = createVertexDeleteBinding(access(root, `x${String((seq += 1))}`)).startProcess(
    createEditProposal(plan.featureId, t, plan.snapshot),
  );
  return committed(res as Parameters<typeof committed>[0]);
}

/** 存続期間の欄の操作を画面と同じ入口で確定する。 */
function live(root: DomainProject, intent: Parameters<ReturnType<typeof createLiveIntervalBinding>['start']>[0]): DomainProject {
  const begun = createLiveIntervalBinding(access(root, `i${String((seq += 1))}`)).start(intent);
  if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
  return committed(begun.result as Parameters<typeof committed>[0]);
}

/** 右の欄の歴史の錨の一覧から、`startYear` に始まる歴史の錨を削除する。 */
function deleteAnchor(root: DomainProject, owner: string, startYear: number): DomainProject {
  const entry = root.histories.find((h) => h.featureId === fid(owner))?.series.entries.find((e) => e.start.year === startYear);
  if (entry === undefined) throw new Error(`${owner} に ${String(startYear)} 年の歴史の錨が無い`);
  return live(root, buildDeleteAnchorIntent(fid(owner), entry.anchor.id));
}

/** 「この年に終わったことにする」。 */
function endHere(root: DomainProject, id: string, year: number): DomainProject {
  const target = endHereTargetOf(root, fid(id), Y(year), calendar);
  if (target.kind === 'refused') throw new Error(target.message);
  return live(root, buildEndHereIntent(fid(id), target.entry.anchor.id, Y(year)));
}

/** その年の、集約地物 `parent` の直轄領の id。 */
function directDomainOf(root: DomainProject, year: number, parent: string): string {
  const f = featuresAt(root, Y(year)).find((x) => x.kind === FEATURE_KIND.Leaf && x.directDomain === true && x.parentId === fid(parent));
  if (f === undefined) throw new Error(`${parent} の直轄領が ${String(year)} 年に居ない`);
  return String(f.id);
}

// --- F8 ------------------------------------------------------------------------------

/** 国 Q（州 E・F。1000 年から）で、2000 年に E を隣の B と合体（結合）した形。 */
function qMergedAt2000(): { readonly root: DomainProject; readonly q: string } {
  let root = reparent(flat(), 1000, ['E', 'F'], parentCreate({ name: 'Q' }, parentNone));
  const q = nameId(root, 1000, 'Q');
  root = merge(root, 2000, ['B', 'E']);
  return { root, q };
}

describe('F8 全部の年から削除の後に歴史の錨を削除しても、上位領域の歴史が中身の無い歴史の錨だけで残らない', () => {
  it('国 Q（州 E・F）。2000 年に E を B と合体 → F を全部の年から削除 → E の 1000 年の歴史の錨を削除すると、Q は記録ごと無くなり保存できる', () => {
    const { root: merged, q } = qMergedAt2000();
    const deleted = del(merged, 'F');
    expectSaves(deleted);
    const after = deleteAnchor(deleted, 'E', 1000);
    expect(seriesOf(after, q)).toBeUndefined();
    expectSaves(after);
  });

  it('全部の年から削除で下位領域を全て失う年から消える上位領域は、形を無くすときと同じく前の歴史の錨に終わりを打つ', () => {
    const { root: merged, q } = qMergedAt2000();
    // 対照: F を 2000 年に形を無くすと、Q の歴史は 1000〜2000 年の錨 1 本になる。
    expect(seriesOf(vanish(merged, 'F', 2000), q)).toBe(`1000-2000{${q}}`);
    // 全部の年から削除でも同じ形（2000 年に中身の無い歴史の錨を残さない）。
    expect(seriesOf(del(merged, 'F'), q)).toBe(`1000-2000{${q}}`);
  });

  it('直轄領を形を無くした後に、上位領域をその直轄領ができた年に終わらせても、直轄領の歴史が中身の無い錨だけで残らない', () => {
    // 1500 年に A を B の下へ（B の残りの土地が直轄領になる）→ 1800 年に直轄領を形を無くす → B を 1500 年に終わらせる。
    let root = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
    const dd = directDomainOf(root, 1500, 'B');
    root = vanish(root, dd, 1800);
    expect(seriesOf(root, dd)).toBe(`1500{${dd}} 1800{}`);
    const after = endHere(root, 'B', 1500);
    expect(seriesOf(after, dd)).toBeUndefined();
    expectSaves(after);
  });

  it('形を無くした年の歴史の錨を持つ地物を、始まりの年に合体（結合）して「再び現れる」を選んでも、中身の無い錨だけの歴史が残らない', () => {
    // E を 1800 年に形を無くす（E の歴史に 1800 年の中身の無い錨が残る）→ 0 年に B と E を合体し、後の年の錨から再び現れる。
    const root = vanish(flat(), 'E', 1800);
    expect(seriesOf(root, 'E')).toBe('0{E} 1800{}');
    const after = merge(root, 0, ['B', 'E'], 'reappear');
    expect(seriesOf(after, 'E')).toBeUndefined();
    expectSaves(after);
  });

  // 次の 2 本は、上の削除の直し（前の錨に終わりを打つ）の前に削除の掃除が残していた形（Q の 2000 年の中身の無い歴史の錨）を
  // 手で組む。読み込みの検査は何も言わない形で、今の画面の操作では作れないが、区間を切った後に歴史を落とす判定が
  // 持ち主の載る錨で見ていることを確かめる。
  /** 国 Q（州 E だけ。1000〜2000 年）。Q の歴史は 1000 年の錨と、2000 年の中身の無い錨。 */
  function qWithEmptyAnchor(): DomainProject {
    const tiles = ['A', 'B', 'C', 'D', 'E'].reduce<ReturnType<typeof leafTile>[]>((done, id, i) => [...done, leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10, undefined, done)], []);
    const eUnderQ = leafTile('E', 10, 10, 10, 10, 'Q', tiles);
    return project([
      ...tiles.slice(0, 4).map((t) => own(String(t.feature.id), [[0, [t.feature], t.vertices]])),
      own('E', [
        [0, [tiles[4]!.feature], tiles[4]!.vertices],
        [1000, [eUnderQ.feature], eUnderQ.vertices, 2000],
      ]),
      own('Q', [
        [1000, [aggregate('Q', ['E'])], []],
        [2000, [], []],
      ]),
    ]);
  }

  it('手で組んだ形: 上位領域の歴史に中身の無い錨が残っていても、下位領域の歴史の錨を削除して上位領域を切ると、歴史ごと落ちる（存続期間の編集の連鎖）', () => {
    const root = qWithEmptyAnchor();
    expectSaves(root);
    const after = deleteAnchor(root, 'E', 1000);
    expect(seriesOf(after, 'Q')).toBeUndefined();
    expectSaves(after);
  });

  it('手で組んだ形: 同じ形で下位領域を所属変更で最上位へ移すと、上位領域は歴史ごと落ちる（所属変更の上位領域の切り）', () => {
    const root = qWithEmptyAnchor();
    const after = reparent(root, 1000, ['E'], parentNone);
    expect(seriesOf(after, 'Q')).toBeUndefined();
    expectSaves(after);
  });
});

// --- F4 ------------------------------------------------------------------------------

// F4: 連合 U ＞ 国 P（州 A・B）で、2999 年に B を P の外へ移してから A を全部の年から削除すると、P は 2999 年から
//     下位領域を失って消えるのに、U の下位領域の一覧に P が残り（U の 1000 年の歴史の錨は 2999 年で割られない）、
//     U の下位領域が P だけなら下位領域の無い U が残っていた。形を無くす・終わらせると同じ形になる。

/** U ＞ P（A・B）。`withQ` なら U ＞ Q（E・F）も。2999 年に B を `to` へ移し、`backAt` の年に B を P へ戻す。 */
function nested(opts: {
  readonly withQ: boolean;
  readonly to: 'Q' | 'top';
  readonly backAt?: number;
  readonly renameAt?: number;
}): {
  readonly root: DomainProject;
  readonly p: string;
  readonly u: string;
} {
  let root = reparent(flat(), 1000, ['A', 'B'], parentCreate({ name: 'P' }, parentCreate({ name: 'U' }, parentNone)));
  const p = nameId(root, 1000, 'P');
  const u = nameId(root, 1000, 'U');
  if (opts.withQ) root = reparent(root, 1000, ['E', 'F'], parentCreate({ name: 'Q' }, parentExisting(fid(u))));
  root = reparent(root, 2999, ['B'], opts.to === 'Q' ? parentExisting(fid(nameId(root, 1000, 'Q'))) : parentNone);
  if (opts.backAt !== undefined) root = reparent(root, opts.backAt, ['B'], parentExisting(fid(p)));
  if (opts.renameAt !== undefined) root = rename(root, p, opts.renameAt, 'P2');
  return { root, p, u };
}

/** その年の集約地物 `id` の下位領域の一覧（並べ替え済み）。居なければ undefined。 */
function childrenAt(root: DomainProject, id: string, year: number): string[] | undefined {
  const f = featureByIdAt(root, Y(year), fid(id));
  return f?.kind === FEATURE_KIND.Aggregate ? f.childIds.map(String).sort() : undefined;
}

const F4_YEARS = [1000, 2998, 2999, 3199, 3200, 3499, 3500, 4000];

/** 削除の結果が、A を 1000 年に形を無くした結果と、上位領域の出入りと下位領域の一覧で同じ。 */
function expectSameAsVanish(root: DomainProject, ids: readonly string[]): void {
  const deleted = del(root, 'A');
  const vanished = vanish(root, 'A', 1000);
  for (const year of F4_YEARS) {
    for (const id of ids) expect([year, id, childrenAt(deleted, id, year)]).toEqual([year, id, childrenAt(vanished, id, year)]);
  }
  expectSaves(deleted);
}

describe('F4 全部の年から削除で途中の年から消える上位領域は、その上の上位領域の下位領域の一覧からも外れる', () => {
  it('U ＞ P（A・B）、U ＞ Q（E・F）。2999 年に B を Q へ所属変更 → A を全部の年から削除すると、2999 年から U の一覧に P が居ない', () => {
    const { root, p, u } = nested({ withQ: true, to: 'Q' });
    const deleted = del(root, 'A');
    expect(childrenAt(deleted, p, 2999)).toBeUndefined();
    expect(childrenAt(deleted, u, 2998)).toEqual([p, nameId(root, 1000, 'Q')].sort());
    expect(childrenAt(deleted, u, 2999)).toEqual([nameId(root, 1000, 'Q')]);
    expectSaves(deleted);
    expectSameAsVanish(root, [p, u]);
  });

  it('U の下位領域が P だけなら、U も 2999 年から居なくなる（形を無くすと同じ）', () => {
    const { root, p, u } = nested({ withQ: false, to: 'top' });
    const deleted = del(root, 'A');
    expect(childrenAt(deleted, u, 2998)).toEqual([p]);
    expect(childrenAt(deleted, u, 2999)).toBeUndefined();
    expectSaves(deleted);
    expectSameAsVanish(root, [p, u]);
  });

  it('3500 年に B が P へ戻るなら、P は 2999〜3500 年だけ U の一覧から外れ、3500 年から戻る（形を無くすと同じ）', () => {
    const { root, p, u } = nested({ withQ: true, to: 'Q', backAt: 3500 });
    const deleted = del(root, 'A');
    expect(childrenAt(deleted, u, 3499)).toEqual([nameId(root, 1000, 'Q')]);
    expect(childrenAt(deleted, u, 3500)).toEqual([p, nameId(root, 1000, 'Q')].sort());
    expectSaves(deleted);
    expectSameAsVanish(root, [p, u]);
  });

  it.each([
    ['U の下位領域が P だけ', false],
    ['U ＞ Q も居る', true],
  ] as const)('%s: B が去った後の 3200 年に P の名前を変えて歴史の錨をもう 1 本作っても、P の 2 本の錨の両方で後始末する', (_name, withQ) => {
    const { root, p, u } = nested({ withQ, to: withQ ? 'Q' : 'top', renameAt: 3200 });
    const deleted = del(root, 'A');
    expect(childrenAt(deleted, p, 3200)).toBeUndefined();
    expect(childrenAt(deleted, u, 3200)).toEqual(withQ ? [nameId(root, 1000, 'Q')] : undefined);
    expectSaves(deleted);
    expectSameAsVanish(root, [p, u]);
  });
});

// --- 自分の歴史の錨を持つ居候（B238 の形） ---------------------------------------------
//
// 1 つの地物の記録が、自分の歴史の錨と、ほかの地物の歴史の錨に年を分けて置かれた形（B238）。開くときの自動の揃えは、
// ファイルのどこかに揃えると片方を捨てる形があると当てないので、この形のまま開くことがある。ほかの地物の歴史の錨を
// 切る・落とす確定は、そこに居候している記録を、自分の歴史の錨へ移してから切る（道連れに消さない）。

/** 面 `id` の、名前を `name` に替えた記録。 */
function namedTile(id: string, x: number, name: string, parent?: string): { feature: Feature; vertices: Vertex[] } {
  const t = leafTile(id, x, 0, 10, 10, parent);
  return { feature: withAttributes(t.feature, createBasicAttributes(name, 0, 1)), vertices: t.vertices };
}

/**
 * 面 X の自分の歴史の錨は 0〜1500 年。1500 年からの X の記録（名前 X-1500）は、面 P の 1500 年の歴史の錨に載る。
 * `pAt1500` が偽なら、P は 1500 年の歴史の錨に載らない（形を無くした年の錨に X だけが残る形）。
 */
function guestInLeaf(pAt1500: boolean): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10);
  const p = leafTile('P', 10, 0, 10, 10, undefined, [a]);
  const x = leafTile('X', 30, 0, 10, 10);
  const x1500 = namedTile('X', 30, 'X-1500');
  return project([
    own('A', [[0, [a.feature], a.vertices]]),
    own('P', [
      [1000, [p.feature], p.vertices],
      [1500, pAt1500 ? [p.feature, x1500.feature] : [x1500.feature], pAt1500 ? [...p.vertices, ...x.vertices] : x.vertices],
    ]),
    own('X', [[0, [x.feature], x.vertices, 1500]]),
  ]);
}

/** その年の地物 `id` の名前（居なければ undefined）。 */
function nameAt(root: DomainProject, id: string, year: number): string | undefined {
  return featureByIdAt(root, Y(year), fid(id))?.attributes.name;
}

describe('自分の歴史の錨を持つ居候の記録は、ほかの地物の歴史の錨を切っても落としても消えない（B238 の形）', () => {
  it('前提: 手で組んだ形は、読み込みの検査が置き場の行だけを言い、保存の前の確認は何も言わない', () => {
    expectSavesAsGuestForm(guestInLeaf(false));
    expectSavesAsGuestForm(guestInLeaf(true));
    expect(nameAt(guestInLeaf(false), 'X', 1600)).toBe('X-1500');
  });

  it('持ち主の載る歴史の錨を削除して、居候だけが残る歴史を落とす（存続期間の編集）', () => {
    const after = deleteAnchor(guestInLeaf(false), 'P', 1000);
    expect(seriesOf(after, 'P')).toBeUndefined();
    expect(nameAt(after, 'X', 1600)).toBe('X-1500');
    expectSaves(after);
  });

  it('形を無くして、居候だけが残る歴史を落とす（削除の写しの確定）', () => {
    const after = vanish(guestInLeaf(false), 'P', 1000);
    expect(seriesOf(after, 'P')).toBeUndefined();
    expect(nameAt(after, 'X', 1600)).toBe('X-1500');
    expectSaves(after);
  });

  it('持ち主を途中の年で終わらせて、居候の載る区間を切る（存続期間の編集）', () => {
    const after = endHere(guestInLeaf(true), 'P', 1200);
    expect(nameAt(after, 'P', 1600)).toBeUndefined();
    expect(nameAt(after, 'X', 1600)).toBe('X-1500');
    expectSaves(after);
  });

  it('全部の年から削除する', () => {
    const after = del(guestInLeaf(true), 'P');
    expect(seriesOf(after, 'P')).toBeUndefined();
    expect(nameAt(after, 'X', 1600)).toBe('X-1500');
    expectSaves(after);
  });

  it('合体（結合）で消える地物の歴史の錨を切る', () => {
    const after = merge(guestInLeaf(true), 1200, ['A', 'P']);
    expect(nameAt(after, 'P', 1600)).toBeUndefined();
    expect(nameAt(after, 'X', 1600)).toBe('X-1500');
    expectSaves(after);
  });

  it('同じ年に自分の歴史の錨にも記録があって中身が食い違うときは、自分の歴史の錨の側を残す（仮決定）', () => {
    // X の自分の歴史の錨は 0 年から終わり無し（leaf-X）。P の 1500 年の歴史の錨にも X の記録（X-1500）がある。
    const a = leafTile('A', 0, 0, 10, 10);
    const p = leafTile('P', 10, 0, 10, 10, undefined, [a]);
    const x = leafTile('X', 30, 0, 10, 10);
    const x1500 = namedTile('X', 30, 'X-1500');
    const root = project([
      own('A', [[0, [a.feature], a.vertices]]),
      own('P', [
        [1000, [p.feature], p.vertices],
        [1500, [p.feature, x1500.feature], [...p.vertices, ...x.vertices]],
      ]),
      own('X', [[0, [x.feature], x.vertices]]),
    ]);
    const after = endHere(root, 'P', 1200);
    expect(nameAt(after, 'P', 1600)).toBeUndefined();
    expect(nameAt(after, 'X', 1600)).toBe('leaf-X');
    expect(seriesOf(after, 'X')).toBe('0{X}');
    expectSaves(after);
  });

  it('居候が、切る上位領域の下位領域なら、移した記録の所属は切った年から外れる', () => {
    // 国 P（1500 年から。下位領域 c）。c の自分の歴史の錨は 0〜1500 年（最上位）で、1500 年からの c の記録は P の歴史の錨に
    // だけある。P を 1700 年に終わらせると、c は 1700 年から最上位になる。
    const c = leafTile('c', 0, 0, 10, 10);
    const cUnderP = leafTile('c', 0, 0, 10, 10, 'P');
    const root = project([
      own('c', [[0, [c.feature], c.vertices, 1500]]),
      own('P', [[1500, [aggregate('P', ['c']), cUnderP.feature], cUnderP.vertices]]),
    ]);
    expectSavesAsGuestForm(root);
    const after = endHere(root, 'P', 1700);
    expect(nameAt(after, 'P', 1800)).toBeUndefined();
    expect(featureByIdAt(after, Y(1600), fid('c'))?.parentId).toBe(fid('P'));
    expect(featureByIdAt(after, Y(1800), fid('c'))?.parentId).toBeUndefined();
    expect(seriesOf(after, 'P')).toBe('1500-1700{P}');
    expectSaves(after);
  });

  it('所属変更で下位領域を失う上位領域の歴史を落とす', () => {
    // 国 Q（州 E）の 1000 年の歴史の錨に、X の 1000 年からの記録（X-1000）が載る。E を最上位へ移すと Q は消える。
    const e = leafTile('E', 10, 0, 10, 10);
    const eUnderQ = leafTile('E', 10, 0, 10, 10, 'Q');
    const x = leafTile('X', 30, 0, 10, 10);
    const x1000 = namedTile('X', 30, 'X-1000');
    const root = project([
      own('E', [
        [0, [e.feature], e.vertices],
        [1000, [eUnderQ.feature], eUnderQ.vertices],
      ]),
      own('Q', [[1000, [aggregate('Q', ['E']), x1000.feature], x1000.vertices]]),
      own('X', [[0, [x.feature], x.vertices, 1000]]),
    ]);
    expectSavesAsGuestForm(root);
    const after = reparent(root, 1000, ['E'], parentNone);
    expect(seriesOf(after, 'Q')).toBeUndefined();
    expect(nameAt(after, 'X', 1100)).toBe('X-1000');
    expectSaves(after);
  });
});
