// どの年からも消えた地物への参照を外す掃除（B191 の段階 3a）。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { CAL as calendar } from '../persistence/fixtures';
import { isDirectDomainLeaf, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { timePointYear } from '../time/time-point';
import type { Vertex } from '../vertex';

import { featureIdsInAnyAnchor, scrubReferencesToVanished } from './vanished-references';

const Y = timePointYear;

type Rec = readonly [number, number | null, readonly Feature[], readonly Vertex[]];

function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, end, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), end === null ? null : Y(end)),
      ),
    },
  };
}

/** 上位領域 P は [1100, 1500) に居て、C を載せる。C は 1100 年から P を指す。K は 1550 年から P を指す。 */
function world(): readonly FeatureHistory[] {
  const c = leafTile('C', 0, 0, 10, 10, 'P');
  const k = leafTile('K', 10, 0, 10, 10, 'P');
  return [
    hist('P', [[1100, 1500, [aggregate('P', ['C'])], []]]),
    hist('C', [[1100, null, [c.feature], c.vertices]]),
    hist('K', [[1550, null, [k.feature], k.vertices]]),
  ];
}

const parentsOf = (histories: readonly FeatureHistory[], id: string): (string | undefined)[] =>
  histories
    .flatMap((h) => h.series.entries)
    .flatMap((e) => e.anchor.snapshot.features)
    .filter((f) => f.id === fid(id))
    .map((f) => (f.parentId === undefined ? undefined : String(f.parentId)));

describe('scrubReferencesToVanished', () => {
  it('消えた上位領域の直轄領は、存在していた年（上位領域が集約地物だった年と、終わった後の年）だけがふつうの面として残る', () => {
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const d = leafTile('D', 10, 0, 10, 10, 'P');
    const before = [
      hist('P', [[1100, 1500, [aggregate('P', ['C', 'D'])], []]]),
      hist('C', [[1100, null, [c.feature], c.vertices]]),
      hist('D', [[1000, null, [{ ...d.feature, directDomain: true }], d.vertices]]),
    ];
    const out = scrubReferencesToVanished(before, before.filter((h) => h.featureId !== fid('P')), calendar);
    const own = out.find((h) => h.featureId === fid('D'))!.series.entries;
    expect(own.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[1100, null]]);
    expect(own[0]!.anchor.snapshot.features.some(isDirectDomainLeaf)).toBe(false);
    expect(parentsOf(out, 'C')).toEqual([undefined]);
  });

  it('どの年からも消えた上位領域を指す記録の所属を、全部の年で外す', () => {
    const before = world();
    // P の系列を落とし、C の所属を外した形（所属変更で P が空になって切られた形）。K は P を指して残る。
    const c = leafTile('C', 0, 0, 10, 10);
    const after = [hist('C', [[1100, null, [c.feature], c.vertices]]), before[2]!];
    const out = scrubReferencesToVanished(before, after, calendar);
    expect(parentsOf(out, 'K')).toEqual([undefined]);
    expect(featureIdsInAnyAnchor(out).has(fid('P'))).toBe(false);
  });

  it('消えた地物を、残る集約地物の下位領域の一覧からも外す', () => {
    const q = aggregate('Q', ['C', 'K']);
    const c = leafTile('C', 0, 0, 10, 10, 'Q');
    const before = [hist('Q', [[1000, null, [q], []]]), hist('C', [[1000, null, [c.feature], c.vertices]])];
    const after = [before[0]!];
    const out = scrubReferencesToVanished(before, after, calendar);
    const qAfter = out[0]!.series.entries[0]!.anchor.snapshot.features[0]!;
    expect(qAfter.kind === 'aggregate' ? qAfter.childIds.map(String) : null).toEqual(['K']);
  });

  it('その年に居ないだけの上位領域（別の年に居る）を指す記録は、そのまま残す', () => {
    const before = world();
    const after = [...before]; // 系列は同じ参照のまま
    expect(scrubReferencesToVanished(before, after, calendar)).toBe(after);
    // P の系列を入れ替えても、P がどこかの年に居れば外さない。
    const p2 = hist('P', [[1100, 1400, [aggregate('P', ['C'])], []]]);
    const after2 = [p2, before[1]!, before[2]!];
    const out = scrubReferencesToVanished(before, after2, calendar);
    expect(out).toBe(after2);
    expect(parentsOf(out, 'K')).toEqual(['P']);
  });

  it('別の系列へ移っただけの地物は消えたと読まない', () => {
    const before = world();
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    // C の記録が P の錨の中へ移った（系列の入れ替え）。
    const after = [hist('P', [[1100, 1500, [aggregate('P', ['C']), c.feature], c.vertices]]), before[2]!];
    expect(scrubReferencesToVanished(before, after, calendar)).toBe(after);
  });
});
