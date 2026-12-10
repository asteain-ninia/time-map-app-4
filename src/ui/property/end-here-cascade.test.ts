// 「この年に終わったことにする」の確定が、直轄領を正しく動かすこと（バグ狩り hunt6 の F8）。
//
// F8: 終わらせる地物の直轄領が、後の年に別の上位領域から移ってきたものだと、移ってくる前の年の分まで消えていた。
//     直轄領を切るのは、その直轄領が終わらせる地物を指している年だけにする。
//
// 操作は画面と同じ道（所属変更の提案 → 本物の束ね、終わらせるは `createLiveIntervalBinding`）で確定し、
// 確定の後に、読み込みの検査・取り消し・やり直し・保存して開き直す、を見る。
//
//   npx vitest run src/ui/property/end-here-cascade.test.ts

import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { planEnding } from '../../domain/affiliation/interval-edit';
import { planAffiliationTargets } from '../../domain/affiliation/preview';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createAnchorEntry } from '../../domain/anchor-series';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-proposal';
import type { Feature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asRingId, asVertexId } from '../../domain/ids';
import {
  checkConsistency,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { collectRawIds } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding, createLiveIntervalBinding } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';

import { buildEndHereIntent, endHereTargetOf } from './interval-edit';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

// --- 道具 ---------------------------------------------------------------------------

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', geo: createGeoParams(40000, 0.0034), gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function own(id: string, records: ReadonlyArray<readonly [number, readonly Feature[], readonly Vertex[]]>): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), null),
      ),
    },
  };
}

/** 最上位の面 A〜F（形を持つ末端地物）。 */
function flat(): DomainProject {
  return project(
    ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => {
      const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10);
      return own(id, [[0, [t.feature], t.vertices]]);
    }),
  );
}

function incons(root: DomainProject): string[] {
  return checkConsistency(root, calendar).inconsistencies.map(
    (i) => `${i.detail ?? ''}:${i.featureIds.map(String).join(',')}@${i.atTime == null ? '-' : String(i.atTime.year)}`,
  );
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

const byId = (root: DomainProject, year: number): Map<string, Feature> =>
  new Map(featuresAt(root, Y(year)).map((f) => [String(f.id), f]));

/** その年に `id` が居れば親（最上位なら null）。居なければ undefined。 */
function parentAt(root: DomainProject, id: string, year: number): string | null | undefined {
  const f = byId(root, year).get(id);
  return f === undefined ? undefined : f.parentId === undefined ? null : String(f.parentId);
}

/** その年の集約地物 `id` の下位領域の一覧（並べ替え済み）。居なければ undefined。 */
function childrenAt(root: DomainProject, id: string, year: number): string[] | undefined {
  const f = byId(root, year).get(id);
  return f?.kind === 'aggregate' ? f.childIds.map(String).sort() : undefined;
}

function idOf(root: DomainProject, year: number, pred: (f: Feature) => boolean): string {
  const f = featuresAt(root, Y(year)).find(pred);
  if (f === undefined) throw new Error('not found');
  return String(f.id);
}

interface Done {
  readonly state: DomainProject;
  readonly undo: DomainProject;
  readonly redo: DomainProject;
}

function undoRedo(res: { status: string; state?: DomainProject; command?: { undo: (s: DomainProject) => { state: DomainProject }; redo: (s: DomainProject) => { state: DomainProject } } }): Done {
  if (res.status !== PROCESS_STATUS.Committed || res.state === undefined || res.command === undefined) {
    throw new Error(`確定しなかった: ${JSON.stringify(res).slice(0, 300)}`);
  }
  const undo = res.command.undo(res.state).state;
  return { state: res.state, undo, redo: res.command.redo(undo).state };
}

let seq = 0;

/** 所属変更（画面と同じく対象を末端へ畳む）。 */
function reparent(root: DomainProject, year: number, targets: readonly string[], decision: ParentDecision): DomainProject {
  const t = Y(year);
  const features = featuresAt(root, t);
  const plan = planAffiliationTargets(features, targets.map(fid));
  const r = buildAffiliationProposalForTargets(features, plan.leafIds, decision, {
    idState: createIdGeneratorState(),
    now: () => 1,
    reservedIds: collectRawIds(root),
    vertexStore: verticesAt(root, t),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r).slice(0, 300)}`);
  const p = `r${String((seq += 1))}`;
  let n = 0;
  const res = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`${p}v${String((n += 1))}`),
    nextRingId: () => asRingId(`${p}r${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, t));
  return undoRedo(res as Parameters<typeof undoRedo>[0]).state;
}

/** 存続期間の欄の操作を画面と同じ入口（`createLiveIntervalBinding.start`）で確定する。 */
function live(root: DomainProject, intent: Parameters<ReturnType<typeof createLiveIntervalBinding>['start']>[0]): Done {
  let n = 0;
  const begun = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv${String((n += 1))}`),
    nextRingId: () => asRingId(`ir${String((n += 1))}`),
  }).start(intent);
  if (!begun.ok) throw new Error(`断られた: ${JSON.stringify(begun.reason)}`);
  return undoRedo(begun.result as Parameters<typeof undoRedo>[0]);
}

/** 「この年に終わったことにする」（画面の入口の断りも通す）。押す前の板の材料（`planEnding`）も返す。 */
function endHere(root: DomainProject, id: string, year: number): Done & { readonly plan: ReturnType<typeof planEnding> } {
  const t = Y(year);
  const history = root.histories.find((h) => h.featureId === fid(id));
  if (history === undefined) throw new Error('自分の系列が無い');
  const target = endHereTargetOf(root, history, t, calendar);
  if (target.kind === 'refused') throw new Error(target.message);
  const plan = planEnding(root.histories, fid(id), t, calendar);
  return { ...live(root, buildEndHereIntent(fid(id), target.entry.anchor.id, t)), plan };
}

/** 確定の後の共通の確かめ（検査・取り消し・やり直し・開き直し）。 */
function expectSound(before: DomainProject, done: Done, years: readonly number[]): void {
  expect(incons(done.state)).toEqual([]);
  expect(JSON.stringify(serialize(done.undo))).toBe(JSON.stringify(serialize(before)));
  expect(JSON.stringify(serialize(done.redo))).toBe(JSON.stringify(serialize(done.state)));
  const re = reopen(done.state);
  expect(incons(re)).toEqual([]);
  for (const year of years) {
    expect([...byId(re, year).keys()].sort()).toEqual([...byId(done.state, year).keys()].sort());
  }
}

/** 押す前の板の材料の「一緒に終わるもの」（id@年→戻る年）。 */
function cascadedOf(plan: ReturnType<typeof planEnding>): string[] {
  return (plan?.cascaded ?? []).map(
    (c) => `${String(c.featureId)}@${String(c.at.year)}${c.whole ? '(whole)' : ''}`,
  );
}

// --- F8 ------------------------------------------------------------------------------

/** ① 1500 年に A を B の下へ移す（B は集約地物＋直轄領 DB）。DB の id も返す。 */
function bWithDirectDomain(): { readonly s: DomainProject; readonly db: string } {
  const s = reparent(flat(), 1500, ['A'], parentExisting(fid('B')));
  return { s, db: idOf(s, 1500, (f) => f.kind === 'leaf' && f.directDomain === true) };
}

describe('F8 終わらせる地物の直轄領は、その地物を指している年だけ一緒に消える', () => {
  it('例の形: ② 3000 年に DB を C の下へ移す ③ C を 2000 年で終わらせる。DB は 2000〜3000 年は B の下に残る', () => {
    const { s: s1, db } = bWithDirectDomain();
    const s = reparent(s1, 3000, [db], parentExisting(fid('C')));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'C', 2000);
    expectSound(s, done, [1999, 2000, 2999, 3000]);
    expect(parentAt(done.state, db, 2500)).toBe('B');
    expect(childrenAt(done.state, 'B', 2500)).toEqual(['A', db].sort());
    expect(parentAt(done.state, db, 3000)).toBeUndefined();
    expect(parentAt(done.state, 'C', 3000)).toBeUndefined();
    expect(done.plan?.promoted).toEqual([]);
    expect(cascadedOf(done.plan)).toEqual([]);
  });

  it('移ってくる前の年に直轄領が最上位だった形: ② 2000 年に DB を最上位へ ③ 3000 年に DB を C の下へ ④ C を 2000 年で終わらせる', () => {
    const { s: s1, db } = bWithDirectDomain();
    let s = reparent(s1, 2000, [db], parentNone);
    s = reparent(s, 3000, [db], parentExisting(fid('C')));
    expect(incons(s)).toEqual([]);
    expect(parentAt(s, db, 2500)).toBeNull();

    const done = endHere(s, 'C', 2000);
    expectSound(s, done, [2000, 2999, 3000]);
    expect(parentAt(done.state, db, 2500)).toBeNull();
    expect(parentAt(done.state, db, 3000)).toBeUndefined();
  });

  it('直轄領が後の年にまた別の上位領域へ移る形: ② 3000 年に DB を C の下へ ③ 4000 年に DB を D の下へ ④ C を 2000 年で終わらせる', () => {
    const { s: s1, db } = bWithDirectDomain();
    let s = reparent(s1, 3000, [db], parentExisting(fid('C')));
    s = reparent(s, 4000, [db], parentExisting(fid('D')));
    expect(incons(s)).toEqual([]);

    const done = endHere(s, 'C', 2000);
    expectSound(s, done, [2500, 3000, 3999, 4000]);
    expect(parentAt(done.state, db, 2500)).toBe('B');
    expect(parentAt(done.state, db, 3500)).toBeUndefined();
    expect(parentAt(done.state, db, 4000)).toBe('D');
    expect(childrenAt(done.state, 'D', 4000)).toContain(db);
  });
});
