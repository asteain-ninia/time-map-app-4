// B160: 後の記録へ所属を引き継ぐ確定も、取り消し 1 回で確定の前へ戻り、やり直しで同じ結果に戻る。
// アプリと同じ所属変更の束ね（createLiveAffiliationBinding）を通す。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt, type AnchorSeries } from '../../domain/anchor-series';
import { parentExisting, parentNone } from '../../domain/affiliation/decision';
import { editFeatureInterval } from '../../domain/affiliation/interval-edit';
import { endRunAt } from '../../domain/affiliation/series-intervals';
import { isTopLevelByUser } from '../../domain/feature';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../../domain/consistency/types';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asRingId, asVertexId } from '../../domain/ids';
import { checkConsistency } from '../../domain/persistence/consistency';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createLiveAffiliationBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const y = timePointYear;

/** 国 N（州 P・Q）を 3400 年で終わらせた形と、国 D（州 D1）。 */
function root(): DomainRoot {
  const p = leafTile('P', 0, 0, 10, 10, 'N');
  const q = leafTile('Q', 10, 0, 10, 10, 'N', [p]);
  const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
  const base: DomainRoot = {
    histories: [
      // 国 N（州 P・Q）と国 D（州 D1）。どれも自分の歴史の錨を持つ。
      { featureId: fid('N'), series: { entries: [createAnchorEntry(anchorOf('n0', [aggregate('N')], []), y(0), null)] } },
      { featureId: fid('P'), series: { entries: [createAnchorEntry(anchorOf('p0', [p.feature], p.vertices), y(0), null)] } },
      { featureId: fid('Q'), series: { entries: [createAnchorEntry(anchorOf('q0', [q.feature], q.vertices), y(0), null)] } },
      { featureId: fid('D'), series: { entries: [createAnchorEntry(anchorOf('d0', [aggregate('D')], []), y(0), null)] } },
      { featureId: fid('D1'), series: { entries: [createAnchorEntry(anchorOf('d10', [d1.feature], d1.vertices), y(0), null)] } },
    ],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const own = base.histories[0]!;
  const r = resolveAt(own.series, y(3400), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  const ended = editFeatureInterval(
    base.histories,
    fid('N'),
    (s: AnchorSeries) => endRunAt(s, fid('N'), anchorId, y(3400), calendar),
    calendar,
  );
  if (!ended.ok) throw new Error('end failed');
  return { ...base, histories: ended.histories };
}

/**
 * その年の実効の上位領域（B191 段階 4）: N が終わった後の年も P の記録は N を指したまま
 * 残るので、生の `parentId` ではなく、その年に居る地物で読んだ所属を見る。
 */
function parentAt(state: DomainRoot, id: string, year: number): string | null | 'absent' {
  const slice = featuresAt(state, y(year));
  const f = slice.find((x) => x.id === fid(id));
  if (f === undefined) return 'absent';
  const parentId = effectiveParentId(f, new Set(slice.map((x) => x.id)));
  return parentId === undefined ? null : String(parentId);
}

describe('B160: 引き継ぐ確定の取り消し', () => {
  it('取り消し 1 回で確定の前へ戻り、やり直しで同じ結果に戻る', () => {
    const before = root();
    const at = y(3200);
    const built = buildAffiliationProposalForTargets(featuresAt(before, at), [fid('P')], parentExisting(fid('D')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: verticesAt(before, at),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    let n = 0;
    const binding = createLiveAffiliationBinding({
      getRoot: () => before,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    });
    const result = binding.startProcess(toAffiliationEditProposal(built.proposal, at));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = result.state;
    expect(parentAt(after, 'P', 3400)).toBe('D');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);

    const undone = result.command.undo(after).state;
    expect(undone).toEqual(before);
    expect(parentAt(undone, 'P', 3400)).toBeNull();
    const redone = result.command.redo(undone).state;
    expect(redone).toEqual(after);
  });

  it('確定・取り消し・やり直しの結果は、動かした州を書き換えた地物として言い、取り消しは生まれた・消えたを入れ替える', () => {
    const before = root();
    const at = y(3200);
    const built = buildAffiliationProposalForTargets(featuresAt(before, at), [fid('P')], parentExisting(fid('D')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: verticesAt(before, at),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    let n = 0;
    const binding = createLiveAffiliationBinding({
      getRoot: () => before,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    });
    const result = binding.startProcess(toAffiliationEditProposal(built.proposal, at));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const done = result.command.execute(before);
    const undone = result.command.undo(done.state);
    const redone = result.command.redo(undone.state);
    expect(done.result.survived.has(fid('P'))).toBe(true);
    expect(done.result.touched.has(fid('P'))).toBe(true);
    expect(undone.result.created).toEqual(done.result.deleted);
    expect(undone.result.deleted).toEqual(done.result.created);
    expect(undone.result.survived).toEqual(done.result.survived);
    expect(undone.result.touched).toEqual(done.result.touched);
    expect(redone.result).toEqual(done.result);
  });

  it('B184: 「最上位へ」の確定が書く印（確定の年と引き継いだ記録）も、取り消し 1 回で消え、やり直しで戻る', () => {
    const before = root();
    const at = y(3200);
    const built = buildAffiliationProposalForTargets(featuresAt(before, at), [fid('P')], parentNone, {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: verticesAt(before, at),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    let n = 0;
    const binding = createLiveAffiliationBinding({
      getRoot: () => before,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    });
    const result = binding.startProcess(toAffiliationEditProposal(built.proposal, at));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = result.state;
    const markedAt = (state: DomainRoot, year: number): boolean | 'absent' => {
      const f = featuresAt(state, y(year)).find((x) => x.id === fid('P'));
      return f === undefined ? 'absent' : isTopLevelByUser(f);
    };
    expect(parentAt(after, 'P', 3200)).toBeNull();
    expect(markedAt(after, 3200)).toBe(true);
    expect(markedAt(after, 3400)).toBe(true);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);

    const undone = result.command.undo(after).state;
    expect(undone).toEqual(before);
    expect(parentAt(undone, 'P', 3200)).toBe('N');
    expect(markedAt(undone, 3400)).toBe(false);
    const redone = result.command.redo(undone).state;
    expect(redone).toEqual(after);
  });

  it('B184: すでに最上位の年（N が終わった後の 3500 年）に「最上位へ」を確定でき、その記録に印が付く。取り消し 1 回で消える', () => {
    // 所有者の形: 国を終わらせたあとで、州をわざと独立させる。終わった後の年では州はもう最上位なので、
    // 所属は変わらないが「利用者が最上位にした」印だけが変わる。この確定がアプリと同じ束ねを通ること。
    const before = root();
    const at = y(3500);
    expect(parentAt(before, 'P', 3500)).toBeNull();
    const built = buildAffiliationProposalForTargets(featuresAt(before, at), [fid('P')], parentNone, {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: verticesAt(before, at),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    let n = 0;
    const binding = createLiveAffiliationBinding({
      getRoot: () => before,
      nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
      nextRingId: () => asRingId(`nr-${String((n += 1))}`),
    });
    const result = binding.startProcess(toAffiliationEditProposal(built.proposal, at));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const after = result.state;
    const markedAt = (state: DomainRoot, year: number): boolean | 'absent' => {
      const f = featuresAt(state, y(year)).find((x) => x.id === fid('P'));
      return f === undefined ? 'absent' : isTopLevelByUser(f);
    };
    expect(markedAt(after, 3400)).toBe(false); // 3400〜3500 年は N が終わったので最上位になった記録のまま
    expect(markedAt(after, 3500)).toBe(true);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);

    const undone = result.command.undo(after).state;
    expect(undone).toEqual(before);
    const redone = result.command.redo(undone).state;
    expect(redone).toEqual(after);
  });
});
