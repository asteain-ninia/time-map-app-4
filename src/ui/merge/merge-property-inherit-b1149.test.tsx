// B1149: 合体した年の利用者入力を引き継ぎ、より新しい年には形だけを引き継ぐ。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate } from '../../domain/deletion/fixtures';
import { isAreaFeature, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import { manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize, type DomainProject } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { buildTmap, readTmap } from '../../shell/io/tmap';

import { box, calendar, hist, problems, project, recordAt, timeOf, tryMerge, type Drawn } from './fixtures-merge-result-series';

function named(drawn: Drawn, name: string, memo: string, ref: string): Drawn {
  if (!isAreaFeature(drawn.feature)) throw new Error('面の記録が必要');
  return {
    ...drawn,
    feature: {
      ...drawn.feature,
      attributes: createBasicAttributes(name, 11, 9999),
      kindLabel: name + '種別',
      color: createColorInfo(false, '#aabbcc', '#172638', '#abcdef', 0.7, 0.9),
      detailDocument: memo,
      referenceName: ref,
    },
  };
}

function result(root: DomainProject, source: string | undefined, ...targets: readonly string[]) {
  const done = tryMerge(root, 1010, targets, 'RES', undefined, source);
  if (done.status !== PROCESS_STATUS.Committed) throw new Error('合体を確定できない: ' + JSON.stringify(done).slice(0, 400));
  return done;
}

function expected(d: Drawn) {
  const f = d.feature;
  return { attributes: f.attributes, kindLabel: f.kindLabel, color: f.color, detailDocument: f.detailDocument, referenceName: f.referenceName };
}
function inherited(root: DomainProject, at: number): Feature {
  const f = recordAt(root, 'RES1', at)?.feature;
  if (f === undefined) throw new Error('結果地物がその年に存在しない');
  return f;
}

function checkNoForeignFields(f: Feature) {
  for (const key of ['parentId', 'directDomain', 'directDomainNamedByUser', 'directDomainColorByUser', 'topLevelByUser']) {
    expect(f).not.toHaveProperty(key);
  }
}

describe('B1149: 結合対象のプロパティを引き継ぐ', () => {
  it('1005年のAの入力を1010年に引き継ぎ、1030年の形の記録でも同じ値を保つ。取り消し・ZIPも一致', () => {
    const a = box('A', 0, 20);
    const edit = named(a, 'A改', 'Aメモ\n2行目', 'A参照');
    const later = named(box('A', 5, 15), '後年A', '後年だけのメモ', '後年参照');
    const b = named(box('B', 20, 20), 'B', '別主体のメモ', '別主体の参照');
    const before = project([hist('A', [[1000, a], [1005, edit], [1030, later]]), hist('B', [[1000, b]])]);
    const done = result(before, 'A', 'A', 'B');
    expect(problems(done.state)).toEqual([]);
    expect(inherited(done.state, 1010)).toMatchObject(expected(edit));
    expect(inherited(done.state, 1030)).toMatchObject(expected(edit));
    expect(recordAt(done.state, 'RES1', 1030)?.entry.start.year).toBe(1030);
    expect(recordAt(done.state, 'A', 1005)?.feature).toMatchObject(expected(edit));
    checkNoForeignFields(inherited(done.state, 1030));
    const undone = done.command.undo(done.state).state;
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(done.command.execute(undone).state, done.state)).toBe(true);
    const bytes = buildTmap({ manifest: serialize(done.state), baseMapImage: new Uint8Array() });
    const read = readTmap(bytes);
    expect(read.ok).toBe(true);
    if (!read.ok) throw new Error('ZIPを開けない');
    const parsed = parseManifest(read.contents.manifest);
    expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('記録を開けない');
    const reopened = manifestToProject(parsed.manifest);
    expect(projectsEqual(reopened, done.state)).toBe(true);
    expect(inherited(reopened, 1030)).toMatchObject(expected(edit));
  });

  it('3つの末端から先頭以外の引き継ぎ元だけを選ぶ', () => {
    const a = named(box('A', 0), 'A', 'Aメモ', 'A参照');
    const b = named(box('B', 10), 'B', 'Bメモ', 'B参照');
    const c = named(box('C', 20), 'C', 'Cメモ', 'C参照');
    const before = project([hist('A', [[1000, a]]), hist('B', [[1000, b]]), hist('C', [[1000, c]])]);
    const f = inherited(result(before, 'B', 'A', 'B', 'C').state, 1010);
    expect(f).toMatchObject(expected(b));
    checkNoForeignFields(f);
  });

  it.each(['aggregate-only', 'mixed-aggregate', 'mixed-leaf'] as const)('%sでも指定した主体の入力だけを引き継ぐ', (kind) => {
    const a = named({ feature: aggregate('A'), vertices: [] }, '甲', '甲メモ', '甲参照');
    const aChild = box('a', 0);
    const childA: Drawn = { ...aChild, feature: { ...aChild.feature, parentId: a.feature.id } };
    const b = named(kind === 'aggregate-only' ? { feature: aggregate('B'), vertices: [] } : box('B', 10), '乙', '乙メモ', '乙参照');
    const bChild = box('b', 10);
    const childB: Drawn = { ...bChild, feature: { ...bChild.feature, parentId: b.feature.id } };
    const before = project([
      hist('A', [[1000, a]]), hist('a', [[1000, childA]]), hist('B', [[1000, b]]),
      ...(kind === 'aggregate-only' ? [hist('b', [[1000, childB]])] : []),
    ]);
    const source = kind === 'mixed-leaf' ? b : a;
    const done = result(before, String(source.feature.id), 'A', 'B');
    expect(problems(done.state)).toEqual([]);
    const f = inherited(done.state, 1010);
    expect(f.kind).toBe('aggregate');
    expect(f).toMatchObject(expected(source));
    checkNoForeignFields(f);
  });

  it('集約の入力と、その直轄領の手本の入力を混ぜない', () => {
    const a = named({ feature: aggregate('A'), vertices: [] }, '甲', '甲本体メモ', '甲本体参照');
    const b = named({ feature: aggregate('B'), vertices: [] }, '乙', '乙本体メモ', '乙本体参照');
    const child = (d: Drawn, owner: Drawn, direct = false): Drawn => ({
      ...d, feature: { ...d.feature, parentId: owner.feature.id,
        ...(direct ? { directDomain: true as const, directDomainNamedByUser: true as const, directDomainColorByUser: true as const } : {}) },
    });
    const aLand = child(named(box('a-land', 10), '甲領', '甲領メモ', '甲領参照'), a, true);
    const bLand = child(named(box('b-land', 30), '乙領', '乙領メモ', '乙領参照'), b, true);
    const before = project([
      hist('A', [[1000, a]]), hist('a', [[1000, child(box('a', 0), a)]]), hist('a-land', [[1000, aLand]]),
      hist('B', [[1000, b]]), hist('b', [[1000, child(box('b', 20), b)]]), hist('b-land', [[1000, bLand]]),
    ]);
    const done = result(before, 'B', 'A', 'B');
    const f = inherited(done.state, 1010);
    expect(f).toMatchObject(expected(b));
    const { features } = effectiveStateAt(done.state, timeOf(1010), calendar);
    const lands = features.filter((land) => isDirectDomainLeaf(land) && land.parentId === f.id);
    expect(lands).toHaveLength(1);
    expect(lands[0]).toMatchObject(expected(bLand));
    expect(lands[0]).toMatchObject({ directDomainNamedByUser: true, directDomainColorByUser: true });
    expect(problems(done.state)).toEqual([]);
  });

  it('新規入力ではどの主体のメモ・参照名も付けない', () => {
    const a = named(box('A', 0), '甲', '甲メモ', '甲参照');
    const b = named(box('B', 10), '乙', '乙メモ', '乙参照');
    const before = project([hist('A', [[1000, a]]), hist('B', [[1000, b]])]);
    const f = inherited(result(before, undefined, 'A', 'B').state, 1010);
    expect(f.attributes.name).toBe('RES');
    expect(f).not.toHaveProperty('detailDocument');
    expect(f).not.toHaveProperty('referenceName');
    checkNoForeignFields(f);
  });
});
