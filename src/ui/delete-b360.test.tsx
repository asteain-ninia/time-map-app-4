// B360: 全部の年から削除の後、下位領域の居ない年の集約地物の記録は残すが、上位領域の一覧と食い違わせない。
import { describe, expect, it } from 'vitest';

import { aggregate, history, leafTile, fid } from '../domain/deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../domain/persistence/fixtures';
import { checkConsistency, manifestToProject, parseManifest, PARSE_OUTCOME, serialize, type DomainProject } from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { featuresAt, recordedFeaturesAt } from './live-lookup';

function oneHistory(id: string, rows: readonly { year: number; end?: number; feature: Feature; vertices?: readonly Vertex[] }[]) {
  return history(id, rows.map((r) => ({ year: r.year, ...(r.end === undefined ? {} : { end: r.end }), features: [r.feature], vertices: r.vertices ?? [] })));
}

function world(extraLevel = false): DomainProject {
  const parent = extraLevel ? 'R' : 'P';
  const c = leafTile('c', 10, 0, 10, 10, 'S');
  const bU = leafTile('b', 0, 0, 10, 10, 'U', [c]);
  const bS = leafTile('b', 0, 0, 10, 10, 'S', [c]);
  return {
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
    histories: [
      oneHistory('b', [{ year: 1200, end: 1400, ...bU }, { year: 1400, ...bS }]),
      oneHistory('c', [{ year: 1000, ...c }]),
      oneHistory('S', [
        { year: 1000, end: 1400, feature: aggregate('S', ['c'], 'P') },
        { year: 1400, feature: aggregate('S', ['b', 'c'], 'P') },
      ]),
      oneHistory('P', [{ year: 1000, feature: aggregate('P', ['S'], extraLevel ? 'R' : 'U') }]),
      ...(extraLevel ? [oneHistory('R', [{ year: 1000, feature: aggregate('R', ['P'], 'U') }])] : []),
      oneHistory('U', [
        { year: 1000, end: 1200, feature: aggregate('U', [parent]) },
        { year: 1200, end: 1400, feature: aggregate('U', ['b', parent]) },
        { year: 1400, feature: aggregate('U', [parent]) },
      ]),
    ],
  };
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw Error('保存した材料が読めない');
  return manifestToProject(parsed.manifest);
}

function children(root: DomainProject, id: string, year: number) {
  const f = recordedFeaturesAt(root, timePointYear(year)).find((f) => f.id === id);
  return f?.kind === FEATURE_KIND.Aggregate ? f.childIds : undefined;
}

/** その年に存在する集約地物 `id` の、存在する下位領域（並べ替え済み）。その年に存在しなければ undefined。 */
function existingChildren(root: DomainProject, id: string, year: number) {
  const features = featuresAt(root, timePointYear(year));
  if (features.find((f) => f.id === id)?.kind !== FEATURE_KIND.Aggregate) return undefined;
  return features.filter((f) => f.parentId === id).map((f) => f.id).sort();
}

function ids(root: DomainProject, year: number) {
  return featuresAt(root, timePointYear(year)).map((f) => f.id).sort();
}

describe('B360 全部の年から削除の後の集約地物の所属', () => {
  for (const extraLevel of [false, true]) {
    it(extraLevel ? '上位領域がさらに一段あっても一覧を揃える' : '5 地物・9 錨。下位領域の居ない年の上位領域の記録は、上位領域の一覧と食い違わない', () => {
      const before = reopen(world(extraLevel));
      expect(before.histories.flatMap((h) => h.series.entries)).toHaveLength(extraLevel ? 10 : 9);
      expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
      expect(checkBeforeSave(before, CAL)).toEqual([]);
      const cmd = createDeleteFeatureCommandForRoot(before, fid('c'))!;
      const after = cmd.execute(before).state;
      const upper = extraLevel ? 'R' : 'P';
      expect(children(after, 'U', 1200)).toEqual(['b', upper]);
      if (extraLevel) expect(children(after, 'R', 1200)).toEqual(['P']);
      expect(children(after, 'P', 1400)).toEqual(['S']);
      // 1400 年より古い年の S と P は、記録（一覧も）が残るが存在しない。U の下位領域に数えるのは b だけ。
      for (const year of [1000, 1200, 1399]) {
        expect(children(after, 'S', year)).toEqual([]);
        expect(children(after, 'P', year)).toEqual(['S']);
        expect(existingChildren(after, 'P', year)).toBeUndefined();
      }
      expect(existingChildren(after, 'U', 1000)).toBeUndefined();
      expect(existingChildren(after, 'U', 1200)).toEqual(['b']);
      expect(existingChildren(after, 'U', 1399)).toEqual(['b']);
      expect(existingChildren(after, 'U', 1400)).toEqual([upper]);
      expect(existingChildren(after, 'P', 1400)).toEqual(['S']);
      expect(after.histories.find((h) => h.featureId === 'U')?.series.entries.map(({ start, end }) => ({ start, end })))
        .toEqual(before.histories.find((h) => h.featureId === 'U')?.series.entries.map(({ start, end }) => ({ start, end })));
      expect(ids(after, 1000)).toEqual([]);
      expect(ids(after, 1200)).toEqual(['U', 'b']);
      expect(ids(after, 1399)).toEqual(['U', 'b']);
      expect(ids(after, 1400)).toEqual(extraLevel ? ['P', 'R', 'S', 'U', 'b'] : ['P', 'S', 'U', 'b']);
      for (const root of [after, reopen(after)]) {
        expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
        expect(checkBeforeSave(root, CAL)).toEqual([]);
        expect(children(root, 'U', 1200)).toEqual(['b', upper]);
      }
      expect(cmd.undo(after).state).toBe(before);
      expect(cmd.redo(before).state).toBe(after);
      expect(children(before, 'P', 1200)).toEqual(['S']);
    });
  }

  it('別の親子組の既存の食い違いを直さない（同じ上位領域の別の子も含む）', () => {
    const base = world();
    const z = leafTile('z', -10, 0, 10, 10, 'U', [leafTile('b', 0, 0, 10, 10)]);
    const k = leafTile('k', 50, 0, 10, 10, 'K');
    const unrelated = oneHistory('K', [{ year: 1000, feature: aggregate('K', []) }]);
    const before = { ...base, histories: [...base.histories, oneHistory('z', [{ year: 1200, ...z }]), oneHistory('k', [{ year: 1000, ...k }]), unrelated] };
    const mismatches = (root: DomainProject) => checkConsistency(root, CAL).inconsistencies
      .filter((x) => x.detail === 'child-parent-mismatch');
    const previous = mismatches(before);
    expect(previous.some((x) => x.featureIds.includes(fid('z')))).toBe(true);
    expect(previous.some((x) => x.featureIds.includes(fid('k')))).toBe(true);
    const after = createDeleteFeatureCommandForRoot(before, fid('c'))!.execute(before).state;
    expect(children(after, 'U', 1200)).toEqual(['b', 'P']);
    expect(children(after, 'U', 1200)).not.toContain('z');
    expect(after.histories.find((h) => h.featureId === 'K')).toEqual(unrelated);
    expect(children(after, 'K', 1200)).toEqual([]);
    expect(mismatches(after)).toEqual(previous);
  });
  it('同じ集約の別の時代の既存の食い違いも変えない', () => {
    const base = world();
    const before = {
      ...base,
      histories: [
        ...base.histories.map((h) =>
          h.featureId === 'P' ? oneHistory('P', [
            { year: 1000, end: 1600, feature: aggregate('P', ['S'], 'U') },
            { year: 1600, feature: aggregate('P', ['S'], 'V') },
          ]) : h.featureId === 'U' ? oneHistory('U', [
            { year: 1000, end: 1200, feature: aggregate('U', ['P']) },
            { year: 1200, end: 1400, feature: aggregate('U', ['b', 'P']) },
            { year: 1400, end: 1600, feature: aggregate('U', ['P']) },
          ]) : h,
        ),
        oneHistory('V', [{ year: 1600, feature: aggregate('V', []) }]),
      ],
    };
    const mismatch = (r: DomainProject) => checkConsistency(r, CAL).inconsistencies.filter((x) => x.detail === 'child-parent-mismatch');
    const old = mismatch(before);
    expect(old).toHaveLength(1);
    expect(old[0]?.featureIds).toEqual(['V', 'P']);
    const after = createDeleteFeatureCommandForRoot(before, fid('c'))!.execute(before).state;
    expect(children(after, 'U', 1200)).toEqual(['b', 'P']);
    expect(children(after, 'V', 1600)).toEqual([]);
    expect(mismatch(after)).toEqual(old);
  });

});
