// U10 measurement harness — criterion 5 (NFR 5.2): exclusion detection on a
// 5,000-terminal synthetic dataset runs in a realistic time, and the indexed
// detector's candidate-visit and geometric-predicate call counts are dramatically
// lower than the naive all-pairs reference. Run as a normal Vitest test so `npm run test` exercises
// it; timings are recorded to the console (not asserted, since wall-clock varies
// by machine — 教訓1.7: keep a measurable indicator, assert the structural win).

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../ids';
import { square } from './fixtures';
import {
  detectTerminalOverlaps,
  detectTerminalOverlapsNaive,
  type PredicateCounter,
  type TerminalShape,
} from './overlap';

/**
 * A deterministic synthetic field of `n` mostly-disjoint terminals laid on a
 * grid with a fixed pseudo-random jitter (no RNG → reproducible). A small unit
 * size relative to the grid pitch keeps overlaps sparse, like a real map.
 */
function syntheticTerminals(n: number): TerminalShape[] {
  const cols = Math.ceil(Math.sqrt(n));
  const pitch = 8;
  const size = 6;
  const out: TerminalShape[] = [];
  for (let i = 0; i < n; i += 1) {
    const gx = (i % cols) * pitch;
    const gy = Math.floor(i / cols) * pitch;
    // Deterministic jitter in [0, 4) from a hash of i (no Math.random). With a
    // pitch of 8 and size 6, this makes SOME neighbours' bboxes touch/overlap —
    // so the predicate IS exercised on real candidates — while most cells stay
    // apart, keeping the predicate-call count far below the all-pairs total.
    const jitter = ((i * 2654435761) % 1000) / 250;
    out.push({ id: asFeatureId(`F${i}`), shape: square(gx + jitter, gy + jitter, size) });
  }
  return out;
}

describe('criterion 5: 5,000-terminal scale measurement (NFR 5.2)', () => {
  it('detects overlaps on 5,000 terminals within a realistic time and O(n)-ish predicate calls', () => {
    const n = 5000;
    const terminals = syntheticTerminals(n);
    const counter: PredicateCounter = { count: 0 };
    let candidateCount = 0;

    const start = performance.now();
    detectTerminalOverlaps(terminals, {
      seamTurns: [0], counter, onlyPair: () => { candidateCount += 1; return true; },
    });
    const elapsedMs = performance.now() - start;

    const allPairs = (n * (n - 1)) / 2; // 12,497,500
    // 候補を絞らず全組の外接矩形を再検査しても積の回数は増えない。索引の後、再検査より前に
    // 通る onlyPair で、実際に処理する組の数も測る（絞り込みを加えないよう常に true）。
    expect(candidateCount).toBeGreaterThan(0);
    expect(candidateCount, '索引から来た組の数').toBeLessThanOrEqual(n * 4);
    expect(counter.count).toBeLessThan(allPairs / 100);

    // Recorded, not asserted (machine-dependent). NFR 5.2 wants "realistic time".
    console.log(
      `[U10 bench] n=${n} indexed: ${elapsedMs.toFixed(1)}ms, candidateVisits=${candidateCount}, predicateCalls=${counter.count} (allPairs=${allPairs})`,
    );
  });

  it('indexed vs naive: same result, far fewer predicate calls (基準3 / 5)', () => {
    // Smaller n so the O(n^2) naive reference stays fast, while still proving the
    // narrowing advantage and result equivalence.
    const n = 300;
    const terminals = syntheticTerminals(n);

    const idxCounter: PredicateCounter = { count: 0 };
    const naiveCounter: PredicateCounter = { count: 0 };

    let candidateCount = 0;
    const tIdx0 = performance.now();
    const indexed = detectTerminalOverlaps(terminals, {
      seamTurns: [0], counter: idxCounter, onlyPair: () => { candidateCount += 1; return true; },
    });
    const tIdx = performance.now() - tIdx0;

    const tNaive0 = performance.now();
    const naive = detectTerminalOverlapsNaive(terminals, { seamTurns: [0], counter: naiveCounter });
    const tNaive = performance.now() - tNaive0;

    // Result sets must match exactly (narrowing loses nothing).
    const keys = (ps: typeof indexed): Set<string> => new Set(ps.map((p) => `${p.a}|${p.b}`));
    expect(keys(indexed)).toEqual(keys(naive));

    // The predicate IS exercised via real candidates (narrowing reaches it)...
    expect(idxCounter.count).toBeGreaterThan(0);
    // ...yet the indexed run calls the costly predicate far less than all-pairs.
    expect(idxCounter.count).toBeLessThan(naiveCounter.count);
    expect(candidateCount).toBeGreaterThanOrEqual(idxCounter.count);
    expect(candidateCount, '索引から来た組の数').toBeLessThanOrEqual(n * 4);

    console.log(
      `[U10 bench] n=${n} indexed=${tIdx.toFixed(1)}ms/${candidateCount} candidates/${idxCounter.count} calls vs naive=${tNaive.toFixed(1)}ms/${naiveCounter.count} calls`,
    );
  });
});
