// 増分 7 の手直し 3 回目（再検証 #1）: 保存前の板が「このまま保存する」と勧める形を、開き直して
// **既定の修復**（各行の先頭）で直しても、記録が全部の年から消えないことを固定する。
//
//   - 集約地物の開始年を前へ動かした形（B74）: 増えた期間は編集のときに末端地物になるので、開き直しても修復を
//     聞かれない。後ろへ動かしてから戻す形は、州の記録が連邦を指したままなので、そのまま戻る（B191 段階 4）。
//   - 古いファイルの「子の居ない年がある集約地物」「その年に居ない親を指す子」: その年に存在しない（最上位と読む）
//     だけなので、修復を聞かれない（問 2 の段 Q2-3・B191）。記録は触らない。
//   - 一度も子を持たない集約地物は「そのまま残す」が既定で、記録は消えない（板の並びは repair-flow-no-effect.test.ts）。
//
// 開き直しは画面の読み込みと同じ関数（serialize → parseManifest → checkConsistency →
// buildRepairRows → applyChosenRepairs）を通す。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../../domain/anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { FeatureId } from '../../domain/ids';
import {
  INCONSISTENCY,
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
} from '../../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createAnchorIntervalCommandForRoot } from '../consistency-interval-binding';
import { featuresAt } from '../live-lookup';
import { buildChangeStartIntent } from '../property/index';

import { REPAIR_OUTCOME, applyChosenRepairs, buildRepairRows } from './repair-flow';

const CAL = getCalendar('gregorian');
const y = timePointYear;

function project(histories: readonly FeatureHistory[]): DomainProject {
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
}

/** 連邦 F（1200 年から）と、自分の系列を持つ州 a・b（1200 年から F の子）。 */
function federation(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'F');
  const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
  return project([
    { featureId: fid('F'), series: { entries: [{ anchor: anchorOf('anchor-F-1200', [aggregate('F', ['a', 'b'])], []), start: y(1200), end: null }] } },
    { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: y(1200), end: null }] } },
    { featureId: fid('b'), series: { entries: [{ anchor: anchorOf('anchor-b', [b.feature], b.vertices), start: y(1200), end: null }] } },
  ]);
}

/** 保存の形へ写して、読み込みの境界（parseManifest）を通して戻す。 */
function reopen(p: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(p))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 開き直して、各行の先頭（既定）の方法で修復する。 */
function reopenWithDefaults(p: DomainProject): { outcome: string; project: DomainProject | null; rows: number } {
  const loaded = reopen(p);
  const report = checkConsistency(loaded, CAL);
  if (report.ok) return { outcome: 'clean', project: loaded, rows: 0 };
  const rows = buildRepairRows(report);
  const choices = new Map(rows.map((r) => [r.index, r.options[0]!.id]));
  const applied = applyChosenRepairs(loaded, rows, choices, CAL);
  return {
    outcome: applied.outcome,
    project: applied.outcome === REPAIR_OUTCOME.Incomplete ? null : applied.project,
    rows: rows.length,
  };
}

/**
 * その年の**実効の**上位領域（B191）。記録の所属が指したままでも、上位領域がその年に
 * 存在しなければ最上位（null）と読む。地物そのものの記録がその年に無ければ undefined。
 * 存続期間の編集は所属を外す錨を書かない（段階 4）ので、生の parentId では読まない。
 */
function parentAt(p: DomainProject, id: string, year: number): string | null | undefined {
  for (const h of p.histories) {
    const r = resolveAt(h.series, y(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
    if (f !== undefined) {
      const parent = effectiveParentId(f, new Set(featuresAt(p, y(year)).map((x) => x.id)));
      return parent === undefined ? null : String(parent);
    }
  }
  return undefined;
}

function changeStart(p: DomainProject, id: string, year: number): DomainProject {
  const own = p.histories.find((h) => h.featureId === fid(id))!;
  const built = createAnchorIntervalCommandForRoot(
    p,
    buildChangeStartIntent(fid(id) as FeatureId, own.series.entries[0]!.anchor.id, y(year)),
  );
  if (!built.ok) throw new Error(JSON.stringify(built.reason));
  return built.command.execute(p).state;
}

describe('既定の修復で記録を全部の年から消さない（手直し 3 回目 1-2 / 再検証 #1）', () => {
  it('(c) 集約地物の開始年を前へ動かした形: 増えた期間は末端地物になり、開き直しても修復を聞かれない（B74）', () => {
    const edited = changeStart(federation(), 'F', 1100);
    expect(parentAt(edited, 'F', 1150)).toBeNull(); // 動かした直後は 1100 年から居る
    const done = reopenWithDefaults(edited);
    expect(done.outcome).toBe('clean');
    const p = done.project!;
    expect(parentAt(p, 'F', 1150)).toBeNull();
    expect(parentAt(p, 'a', 1150)).toBeUndefined();
    expect(parentAt(p, 'F', 1300)).toBeNull();
    expect(parentAt(p, 'a', 1300)).toBe('F');
    expect(parentAt(p, 'b', 1300)).toBe('F');
  });

  it('(c) 後ろへ動かした形は開き直しても修復を聞かれない。そこから戻すと、州は記録のまま連邦の下へ戻る（B191 段階 4）', () => {
    const later = changeStart(federation(), 'F', 1300);
    expect(reopenWithDefaults(later).outcome).toBe('clean');
    expect(parentAt(later, 'a', 1250)).toBeNull();
    const own = later.histories.find((h) => h.featureId === fid('F'))!;
    // 後ろへ動かす編集は所属を外す錨を書かない（B191 段階 4）ので、州の記録は F を
    // 指したまま。開始年を戻せばその期間も F の下に戻るだけで、末端地物にする区間に
    // 子が最上位で残る形（B74 の質問 b の断り）にはならない。
    const back = createAnchorIntervalCommandForRoot(
      later,
      buildChangeStartIntent(fid('F') as FeatureId, own.series.entries[0]!.anchor.id, y(1200)),
    );
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const restored = back.command.execute(later).state;
    expect(parentAt(restored, 'a', 1250)).toBe('F');
    expect(parentAt(restored, 'b', 1250)).toBe('F');
    expect(reopenWithDefaults(restored).outcome).toBe('clean');
  });

  it('(b) 子の開始年を親より前へ動かしても、親が存在しない区間だけ実効で最上位と読み（記録は指したまま）、開き直しで修復を聞かれない', () => {
    const edited = changeStart(federation(), 'a', 1100);
    expect(parentAt(edited, 'a', 1150)).toBeNull();
    expect(parentAt(edited, 'a', 1300)).toBe('F');
    expect(reopenWithDefaults(edited).outcome).toBe('clean');
  });

  it('古いファイル: 子の居ない区間を持つ集約地物は、その区間に存在しないだけなので、修復の板を出さずに開く（記録は触らない）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const old = project([
      {
        featureId: fid('F'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-F-1200', [aggregate('F', ['a'])], []), start: y(1200), end: null },
            { anchor: anchorOf('anchor-F-1400', [aggregate('F', [])], []), start: y(1400), end: null },
          ],
        },
      },
      { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: y(1200), end: y(1400) }] } },
    ]);
    const done = reopenWithDefaults(old);
    expect(done.outcome).toBe('clean');
    expect(parentAt(done.project!, 'F', 1300)).toBeNull();
    expect(parentAt(done.project!, 'a', 1300)).toBe('F');
    expect(parentAt(done.project!, 'F', 1500)).toBeNull();
  });

  it('古いファイル: その年に存在しない上位領域を指す子は、食い違いと言わず、修復の板を出さずに開く（B191。その年は最上位と読む）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
    const old = project([
      { featureId: fid('F'), series: { entries: [{ anchor: anchorOf('anchor-F-1200', [aggregate('F', ['a', 'b'])], []), start: y(1200), end: null }] } },
      { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: y(1100), end: null }] } },
      { featureId: fid('b'), series: { entries: [{ anchor: anchorOf('anchor-b', [b.feature], b.vertices), start: y(1200), end: null }] } },
    ]);
    expect(checkConsistency(old, CAL).inconsistencies.filter((i) => i.kind === INCONSISTENCY.TreeTopology)).toEqual([]);
    expect(reopenWithDefaults(old).outcome).toBe('clean');
  });

  it('一度も子を持たない集約地物は、既定の「そのまま残す」で記録を消さない（締め C）', () => {
    const lonely = project([
      { featureId: fid('L'), series: { entries: [{ anchor: anchorOf('anchor-L', [aggregate('L', [])], []), start: y(1000), end: null }] } },
    ]);
    const done = reopenWithDefaults(lonely);
    expect(done.outcome).toBe(REPAIR_OUTCOME.Applied);
    expect(parentAt(done.project!, 'L', 1500)).toBeNull();
  });

  it('4 回目 #3: 集約地物の錨の中に、その子でない地物の記録があるファイルでも、置き場の行が揃え、その記録を道連れにしない', () => {
    // F の錨: 1000 年 {F{a,b}, a<F>, b<F>}（1300 年で終わり）と、1500 年 {F{}, a, b}（a・b は F の子ではない）。
    // 修復のダイアログは置き場の行（下位領域ごとの歴史の錨へ移す）を当てる（B58-5）。1500 年からの F は下位領域が
    // 居ないので存在しないだけで、行にならない（問 2 の段 Q2-3。記録は残る）。
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
    const aTop = leafTile('a', 0, 0, 10, 10, undefined, [a, b]);
    const bTop = leafTile('b', 10, 0, 10, 10, undefined, [a, b, aTop]);
    const old = project([
      {
        featureId: fid('F'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-F-1000', [aggregate('F', ['a', 'b']), a.feature, b.feature], [...a.vertices, ...b.vertices]), start: y(1000), end: y(1300) },
            { anchor: anchorOf('anchor-F-1500', [aggregate('F', []), aTop.feature, bTop.feature], [...aTop.vertices, ...bTop.vertices]), start: y(1500), end: null },
          ],
        },
      },
    ]);
    const done = reopenWithDefaults(old);
    expect(done.outcome).toBe(REPAIR_OUTCOME.Applied);
    const p = done.project!;
    expect(parentAt(p, 'a', 1200)).toBe('F');
    expect(parentAt(p, 'a', 1550)).toBeNull();
    expect(parentAt(p, 'b', 3000)).toBeNull();
    expect(parentAt(p, 'F', 1550)).toBeNull();
    expect(parentAt(p, 'F', 1200)).toBeNull();
  });

  it('集約地物の錨の中に、自分の歴史の錨を持つ地物の後の年の記録があるファイルでも、置き場の行が揃え、その記録を道連れにしない（B238 の形）', () => {
    // F の錨: 1000 年 {F{a}, a<F>}（1300 年で終わり）と、1500 年 {F{}, c}。c は自分の歴史の錨を 0〜1500 年に持ち、
    // 1500 年からの記録（名前 c-1500）は F の錨にだけある。
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const c = leafTile('c', 20, 0, 10, 10);
    const c1500 = { ...c.feature, attributes: { ...c.feature.attributes, name: 'c-1500' } };
    const old = project([
      {
        featureId: fid('F'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-F-1000', [aggregate('F', ['a']), a.feature], a.vertices), start: y(1000), end: y(1300) },
            { anchor: anchorOf('anchor-F-1500', [aggregate('F', []), c1500], c.vertices), start: y(1500), end: null },
          ],
        },
      },
      { featureId: fid('c'), series: { entries: [{ anchor: anchorOf('anchor-c', [c.feature], c.vertices), start: y(0), end: y(1500) }] } },
    ]);
    const done = reopenWithDefaults(old);
    expect(done.outcome).toBe(REPAIR_OUTCOME.Applied);
    const p = done.project!;
    expect(parentAt(p, 'F', 1550)).toBeNull();
    const named = (year: number): string | undefined => {
      for (const h of p.histories) {
        const r = resolveAt(h.series, y(year), CAL);
        const f = r.kind === 'present' ? r.entry.anchor.snapshot.features.find((x) => x.id === fid('c')) : undefined;
        if (f !== undefined) return f.attributes.name;
      }
      return undefined;
    };
    expect(named(1000)).toBe('leaf-c');
    expect(named(1550)).toBe('c-1500');
  });
});
