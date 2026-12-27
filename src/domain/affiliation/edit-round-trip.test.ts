// 編集して手で戻す 2 手（「この年で終了する」→ 終了年を消す、所属変更で移す → 移した歴史の錨を削除する）の後、
// **全部の系列が編集の前と丸ごと同じ**であること（問 2 の段 Q2-13）。上位領域の記録には下位領域の一覧を書かないので、
// 下位領域の出入りで上位領域の歴史の錨は増えず、歴史の錨の削除・移動で一覧だけが古くなること（B255・B355）も無い。

import { describe, expect, it } from 'vitest';

import { changeStart, deleteAnchor, resolveAt, setEnd } from '../anchor-series';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { applyAffiliationProposal, toAffiliationEditProposal } from '../editing/apply-affiliation-proposal';
import { withParentId } from '../feature';
import { existenceIndexOf, recordedChildrenAt, recordedSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { createIdGeneratorState } from '../id-generator';
import type { FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { timePointYear } from '../time/time-point';

import { parentExisting, parentNone, type ParentDecision } from './decision';
import { editFeatureInterval, type FeatureIntervalEditResult } from './interval-edit';
import { buildAffiliationProposalForTargets } from './proposal';
import { endRunAt } from './series-intervals';

const y = timePointYear;
const projectOf = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

function anchorAt(histories: readonly FeatureHistory[], id: FeatureId, year: number) {
  const r = resolveAt(histories.find((h) => h.featureId === id)!.series, y(year), CAL);
  if (r.kind !== 'present') throw new Error(`${String(id)}: ${String(year)} 年に歴史の錨が無い`);
  return r.entry.anchor.id;
}

function applied(result: FeatureIntervalEditResult): readonly FeatureHistory[] {
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  return result.histories;
}

function endThenClear(histories: readonly FeatureHistory[], id: FeatureId, year: number): readonly FeatureHistory[] {
  const anchorId = anchorAt(histories, id, year);
  const ended = applied(editFeatureInterval(histories, id, (s) => endRunAt(s, id, anchorId, y(year), CAL), CAL));
  return applied(editFeatureInterval(ended, id, (s) => setEnd(s, anchorId, null, CAL), CAL));
}

function moveTo(histories: readonly FeatureHistory[], id: FeatureId, decision: ParentDecision, year: number): readonly FeatureHistory[] {
  const root = projectOf(histories);
  const slice = recordedSliceAt(histories, y(year), CAL);
  const built = buildAffiliationProposalForTargets(slice.features, [id], decision, {
    idState: createIdGeneratorState(),
    now: () => 0,
    vertexStore: sliceVertexStore(slice),
  });
  if (built.status !== 'proposal') throw new Error(JSON.stringify(built));
  return applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, y(year)), CAL).histories;
}

/** 連合 U ＞ 国 P（州 a・b）・国 Q（州 c）。P は 1500 年に改名する。 */
function world(): readonly FeatureHistory[] {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 20, 0, 10, 10, 'P');
  const c = leafTile('c', 40, 0, 10, 10, 'Q');
  const p = aggregate('P', 'U');
  const renamed = { ...p, attributes: { ...p.attributes, name: '改名後' } };
  return [
    history('U', [{ year: 1000, features: [aggregate('U')], vertices: [] }]),
    history('P', [
      { year: 1000, features: [p], vertices: [] },
      { year: 1500, features: [renamed], vertices: [] },
    ]),
    history('Q', [{ year: 1000, features: [aggregate('Q', 'U')], vertices: [] }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
  ];
}

const childrenAt = (histories: readonly FeatureHistory[], id: string, year: number) =>
  recordedChildrenAt(existenceIndexOf(histories, CAL), fid(id), y(year)).map(String);
const startsOf = (histories: readonly FeatureHistory[], id: string) =>
  histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) => e.start.year);

describe('終わらせる → 終了年を消す', () => {
  it.each([
    ['ほかの下位領域が残る州', 'a'],
    ['国の唯一の州（終わらせると国も存在しなくなる）', 'c'],
    ['集約地物の国', 'Q'],
  ])('%s: 全部の系列が編集の前と丸ごと同じ', (_, id) => {
    const base = world();
    expect(checkConsistency(projectOf(base), CAL).inconsistencies).toEqual([]);
    expect(endThenClear(base, fid(id), 1300)).toEqual(base);
  });

  it('国を終わらせた年より後に、州が印の無い最上位になる記録でも、州は国の下へ戻らない', () => {
    // 開いたファイルには、最上位の印（`topLevelByUser`）の無い独立の記録がある。
    const base = world().map((h) => {
      const [first] = h.series.entries;
      if (h.featureId !== fid('a') || first === undefined) return h;
      const { features, vertices } = first.anchor.snapshot;
      return history('a', [
        { year: 1000, features, vertices: [...vertices.byId.values()] },
        { year: 1400, features: features.map((f) => withParentId(f, undefined)), vertices: [...vertices.byId.values()] },
      ]);
    });
    expect(endThenClear(base, fid('P'), 1300).find((h) => h.featureId === fid('a'))).toEqual(base.find((h) => h.featureId === fid('a')));
  });

  it('終わらせただけの記録も、書き換わるのは終わらせた州の系列だけ', () => {
    const base = world();
    const ended = applied(
      editFeatureInterval(base, fid('a'), (s) => endRunAt(s, fid('a'), anchorAt(base, fid('a'), 1300), y(1300), CAL), CAL),
    );
    expect(ended.filter((h, i) => h !== base[i]).map((h) => String(h.featureId))).toEqual(['a']);
  });
});

describe('所属変更で移す → 移した歴史の錨を削除する', () => {
  it.each([
    ['ほかの下位領域が残る国から、ほかの国へ', 'a', parentExisting(fid('Q'))],
    ['国の唯一の州を、ほかの国へ（元の国は存在しなくなる）', 'c', parentExisting(fid('P'))],
    ['国を最上位へ', 'Q', parentNone],
  ])('%s: 全部の系列が編集の前と丸ごと同じ', (_, id, decision) => {
    const base = world();
    const moved = moveTo(base, fid(id), decision, 1300);
    expect(moved.filter((h, i) => h !== base[i]).map((h) => String(h.featureId))).toEqual([id]);
    const back = applied(
      editFeatureInterval(moved, fid(id), (s) => deleteAnchor(s, anchorAt(moved, fid(id), 1300), CAL), CAL),
    );
    expect(back).toEqual(base);
  });
});

describe('歴史の錨が別の年を覆うようになっても、下位領域はその年の所属のまま', () => {
  it('B255: 州が移った後の国の歴史の錨を削除しても、国の歴史の錨は割れず、州は移った先に居る', () => {
    const moved = moveTo(world(), fid('a'), parentExisting(fid('Q')), 1300);
    const deleted = applied(editFeatureInterval(moved, fid('P'), (s) => deleteAnchor(s, anchorAt(moved, fid('P'), 1500), CAL), CAL));
    expect(startsOf(deleted, 'P')).toEqual([1000]);
    expect([1200, 1600].map((year) => childrenAt(deleted, 'P', year))).toEqual([['a', 'b'], ['b']]);
    expect([1200, 1600].map((year) => childrenAt(deleted, 'Q', year))).toEqual([['c'], ['a', 'c']]);
    expect(checkConsistency(projectOf(deleted), CAL).inconsistencies).toEqual([]);
  });

  it('B355: 形を無くした記録の後の国の開始年を動かして戻すと、その間に州が移っていても記録が元に戻る', () => {
    const vanished = world().map((h) =>
      h.featureId !== fid('P')
        ? h
        : history('P', [
            { year: 1000, features: h.series.entries[0]!.anchor.snapshot.features, vertices: [] },
            { year: 1200, features: [], vertices: [] },
            { year: 1500, features: h.series.entries[1]!.anchor.snapshot.features, vertices: [] },
          ]),
    );
    const base = moveTo(vanished, fid('a'), parentExisting(fid('Q')), 1600);
    const anchorId = anchorAt(base, fid('P'), 1500);
    const later = applied(editFeatureInterval(base, fid('P'), (s) => changeStart(s, anchorId, y(1800), CAL), CAL));
    expect(applied(editFeatureInterval(later, fid('P'), (s) => changeStart(s, anchorId, y(1500), CAL), CAL))).toEqual(base);
    expect(startsOf(base, 'P')).toEqual([1000, 1200, 1500]);
  });
});
