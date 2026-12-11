// その年に存在しない集約地物を行き先にするときの、候補の母集団と、確定・予告が読む地物（問 2 の段 Q2-11a。
// `candidates.ts` の `destinationCandidateFeatures`・`featuresWithDestination`）。
//
//   npx vitest run src/domain/affiliation/absent-destination.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, fid, leafTile, randomHistories } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { absentAggregates, existingFeatures, recordedSliceAt } from '../hierarchy/existence';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { allowedMergeParentCandidates, mergeParentVerdict } from '../merge/candidates';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import {
  AFFILIATION_REJECT,
  destinationCandidateFeatures,
  featuresWithDestination,
  isLegalNewParent,
} from './candidates';
import { aggregatesEmptiedByMove } from './emptied-parents';

const calendar = getCalendar('gregorian');
const leaf = (id: string, parent?: string): Feature => leafTile(id, 0, 0, 10, 10, parent).feature;
const ids = (features: readonly Feature[]): string[] => features.map((f) => String(f.id));

/** P（存在）＞ B（存在しない）＞ A（存在しない）。P の下の末端地物は L。離れた所に存在しない集約地物 Q。 */
function nested(): { recorded: readonly Feature[]; existing: readonly Feature[]; absent: readonly Feature[] } {
  const recorded = [
    aggregate('B', ['A'], 'P'),
    aggregate('P', ['B', 'L']),
    leaf('L', 'P'),
    aggregate('Q', []),
    aggregate('A', [], 'B'),
  ];
  return { recorded, existing: existingFeatures(recorded), absent: absentAggregates(recorded) };
}

describe('行き先の候補の母集団（destinationCandidateFeatures）', () => {
  it('存在する地物の後ろに、存在しない集約地物を全部並べる', () => {
    const { existing, absent } = nested();
    expect(ids(existing)).toEqual(['P', 'L']);
    expect(ids(destinationCandidateFeatures(existing, absent))).toEqual(['P', 'L', 'B', 'Q', 'A']);
  });

  it('存在しない集約地物が無ければ、存在する地物の配列をそのまま返す', () => {
    const { existing } = nested();
    expect(destinationCandidateFeatures(existing, [])).toBe(existing);
  });
});

describe('確定と予告が読む地物（featuresWithDestination）', () => {
  it('行き先と、その上の存在しない集約地物だけを足す（選んでいない存在しない集約地物は足さない）。並びは記録の断面の順', () => {
    const { recorded, existing } = nested();
    expect(ids(featuresWithDestination(existing, recorded, fid('A')))).toEqual(['B', 'P', 'L', 'A']);
    expect(ids(featuresWithDestination(existing, recorded, fid('B')))).toEqual(['B', 'P', 'L']);
    expect(ids(featuresWithDestination(existing, recorded, fid('Q')))).toEqual(['P', 'L', 'Q']);
  });

  it('行き先が存在する地物・最上位なら、存在する地物の配列をそのまま返す', () => {
    const { recorded, existing } = nested();
    expect(featuresWithDestination(existing, recorded, fid('P'))).toBe(existing);
    expect(featuresWithDestination(existing, recorded, undefined)).toBe(existing);
    expect(featuresWithDestination(existing, recorded, fid('どこにも居ない'))).toBe(existing);
  });

  it('並びを記録の断面の順のまま返すので、行き先の上の存在する上位領域の森の下位領域の順が、記録の写しと変わらない', () => {
    // P の写しは [B, L]。B を後ろへ回すと、森の順は [L, B] になり、提案が P を書き直す。
    const { recorded, existing } = nested();
    const features = featuresWithDestination(existing, recorded, fid('B'));
    expect(directChildIds(buildForest(features), fid('P'))).toEqual([fid('B'), fid('L')]);
  });

  it('行き先の上まで読むので、その上の存在する上位領域を「下位領域を全て失う」と数えない', () => {
    const { recorded, existing, absent } = nested();
    // 行き先 A だけを足すと、P の下位領域は L だけに見え、L を移すと P が空になると数えてしまう。
    expect(aggregatesEmptiedByMove([...existing, ...absent.filter((f) => f.id === fid('A'))], [fid('L')], fid('A'))).toEqual([
      fid('P'),
    ]);
    expect(aggregatesEmptiedByMove(featuresWithDestination(existing, recorded, fid('A')), [fid('L')], fid('A'))).toEqual([]);
  });

  it('全部足すと、選んでいない存在しない集約地物まで「自動で消える」と数えるので、足さない', () => {
    const { existing, absent } = nested();
    expect(aggregatesEmptiedByMove(destinationCandidateFeatures(existing, absent), [fid('L')], fid('A'))).toEqual([
      fid('Q'),
    ]);
  });

  it('行き先より上の存在しない集約地物は、子の並びの写しを、返す地物に居る下位領域だけにして足す', () => {
    // P（存在）＞ B（存在しない）＞ A・X（どちらも存在しない）。行き先は A。B の写しは [A, X]。
    const recorded = [
      aggregate('P', ['L', 'B']),
      leaf('L', 'P'),
      aggregate('B', ['A', 'X'], 'P'),
      aggregate('A', ['Y'], 'B'),
      aggregate('X', [], 'B'),
      aggregate('Y', [], 'A'),
    ];
    const features = featuresWithDestination(existingFeatures(recorded), recorded, fid('A'));
    expect(ids(features)).toEqual(['P', 'L', 'B', 'A']);
    const childIdsOf = (id: string): string[] | null => {
      const f = features.find((x) => x.id === fid(id));
      return f?.kind === 'aggregate' ? f.childIds.map(String) : null;
    };
    // 提案は、森と写しが違う集約地物を書き直す。B はこの確定で下位領域が変わらないので、森に合わせて渡す。
    expect(childIdsOf('B')).toEqual(['A']);
    // 行き先 A は下位領域を得て書き直される（確定が全部の年の写しを揃え直す）ので、記録の写しのまま。
    expect(childIdsOf('A')).toEqual(['Y']);
    expect(features.find((x) => x.id === fid('A'))).toBe(recorded[3]);
    // 存在する地物には触らない。
    expect(features.find((x) => x.id === fid('P'))).toBe(recorded[0]);
  });

  it('所属が輪になった存在しない集約地物でも止まる', () => {
    const recorded = [aggregate('A', ['B'], 'B'), aggregate('B', ['A'], 'A'), leaf('x')];
    expect(ids(featuresWithDestination(existingFeatures(recorded), recorded, fid('A')))).toEqual(['A', 'B', 'x']);
  });
});

describe('候補として選べるかの答えは、母集団の森でも、確定が読む地物の森でも同じ（教訓 5.26）', () => {
  it('対象の下に居る存在しない集約地物は、どちらの森でも輪になると断る', () => {
    // 国 T（州 T1）の下に B、その下に A（B・A は存在しない）。T を結合の対象にして、結果地物を A の下には置けない。
    const recorded = [aggregate('T', ['T1', 'B']), leaf('T1', 'T'), aggregate('B', ['A'], 'T'), aggregate('A', [], 'B')];
    const existing = existingFeatures(recorded);
    const absent = absentAggregates(recorded);
    const cycle = { ok: false, reason: AFFILIATION_REJECT.Cycle };
    expect(mergeParentVerdict(buildForest(destinationCandidateFeatures(existing, absent)), [fid('T')], fid('A'))).toEqual(cycle);
    expect(mergeParentVerdict(buildForest(featuresWithDestination(existing, recorded, fid('A'))), [fid('T')], fid('A'))).toEqual(cycle);
    expect(allowedMergeParentCandidates(existing, [fid('T')], absent)).toEqual([]);
    // 州 T1 を所属変更で A の下へ移すのは、輪にならない（T ＞ B ＞ A ＞ T1）。
    expect(isLegalNewParent(buildForest(featuresWithDestination(existing, recorded, fid('A'))), fid('T1'), fid('A'))).toEqual({
      ok: true,
    });
  });

  it('でたらめな記録（壊れた形を含む）の全部の対象と候補で一致する', () => {
    let compared = 0;
    let absentCandidates = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const histories = randomHistories(seed);
      for (const year of [1000, 1100, 1200, 1300]) {
        const recorded = recordedSliceAt(histories, timePointYear(year), calendar).features;
        const existing = existingFeatures(recorded);
        const absent = absentAggregates(recorded);
        if (absent.length === 0) continue;
        const pool = destinationCandidateFeatures(existing, absent);
        const poolForest = buildForest(pool);
        for (const candidate of pool) {
          const confirmForest = buildForest(featuresWithDestination(existing, recorded, candidate.id));
          for (const target of existing) {
            const inPool = isLegalNewParent(poolForest, target.id, candidate.id);
            const atConfirm = isLegalNewParent(confirmForest, target.id, candidate.id);
            if (JSON.stringify(inPool) !== JSON.stringify(atConfirm)) {
              throw new Error(
                `種 ${String(seed)}・${String(year)} 年: 対象 ${String(target.id)}・候補 ${String(candidate.id)} で、母集団の森は ${JSON.stringify(inPool)}、確定の森は ${JSON.stringify(atConfirm)}`,
              );
            }
            compared += 1;
          }
          if (absent.includes(candidate)) absentCandidates += 1;
        }
      }
    }
    // 空回りしていないこと（存在しない集約地物を候補にした組を、実際に比べている）。
    expect(absentCandidates).toBeGreaterThan(100);
    expect(compared).toBeGreaterThan(1000);
  });
});
