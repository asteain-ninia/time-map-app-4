// 後の年の動きを集める `vertexTracksAfter` が、使い回す索引（`LaterBodies`。B490）を渡しても渡さなくても同じ答えを返すこと。
// 重なりの解決と同じく、古い年から順に 1 本ずつ書きながら、同じ索引で引き続ける。
//
//   npx vitest run src/domain/editing/later-bodies.property.test.ts

import { describe, expect, it } from 'vitest';

import { applyPastEdit, createAnchorEntry, type AnchorEntry } from '../anchor-series';
import { anchorOf, fid, leafTile, rng } from '../deletion/fixtures';
import { asVertexId, type VertexId } from '../ids';
import type { WorldCoordinate } from '../coordinate';
import type { FeatureHistory } from '../persistence/serialize';
import type { SnapMark } from '../snap-mark';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { LaterBodies } from './later-bodies';
import { vertexTracksAfter } from './vertex-track-follow';

const CAL = getCalendar('gregorian');

describe('後の年の動きの索引', () => {
  it('索引を渡しても、集める動きは変わらない（並びの壊れた系列・複数の歴史・書き置きを含む）', () => {
    const seen = { still: 0, moving: 0 };
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = rng(seed);
      const int = (n: number): number => Math.floor(next() * n);
      // 頂点 id は 2 つの名前の四角で共有する。動く四角は、まれに位置が変わる。
      const tileOf = (name: string, x: number) => {
        const tile = leafTile(name, x, 0, 10, 10);
        return anchorOf(`x-${String(int(1e9))}`, [tile.feature], tile.vertices);
      };
      const entriesOf = (count: number, moves: number): AnchorEntry[] => {
        let x = 0;
        return Array.from({ length: count }, (_, i) => {
          if (next() < moves) x += 1 + int(2);
          return createAnchorEntry(tileOf(next() < 0.5 ? 'p' : 'q', x), timePointYear(i * 2), next() < 0.1 ? timePointYear(i * 2 + 1) : null);
        });
      };
      let histories: readonly FeatureHistory[] = Array.from({ length: 1 + int(3) }, (_, h) => {
        const entries = entriesOf(h === 0 || next() < 0.5 ? 130 + int(20) : 1 + int(5), [0, 0.01, 0.05][int(3)]!);
        if (next() < 0.1) entries.reverse();
        return { featureId: fid(`h${String(h)}`), series: { entries } };
      });
      const idOf = (): VertexId => asVertexId(`v-${['p', 'q', 'none'][int(3)]!}-${String(int(4))}`);
      const marks: SnapMark[] = Array.from({ length: int(3) }, () => ({
        at: timePointYear(int(300)), from: idOf(), to: idOf(), ...(next() < 0.5 ? { trackedBefore: null } : {}),
      }));
      const later = new LaterBodies(CAL);
      for (let year = int(4); year < 300; year += 1 + int(12)) {
        const at = timePointYear(year);
        const targets = new Map<VertexId, WorldCoordinate>();
        const from = histories[int(histories.length)]!.series.entries;
        for (const body of from[int(from.length)]!.anchor.snapshot.vertices.byId.values()) targets.set(body.id, body.coordinate);
        if (next() < 0.3) targets.set(idOf(), { lon: int(3), lat: 0 });
        const expected = vertexTracksAfter(histories, marks, targets, at, CAL);
        expect(vertexTracksAfter(histories, marks, targets, at, CAL, later)).toEqual(expected);
        if (expected.size === 0) seen.still += 1;
        else seen.moving += 1;
        // その年の歴史の錨を書き込む。まれに、より新しい年の歴史の錨も書き換わる（索引を
        // 作ったときと違う並びになる）。
        histories = histories.map((h) => {
          if (next() < 0.4) return h;
          const series = applyPastEdit(h.series, at, () => tileOf('p', int(3)), CAL, 'userEdit');
          if (next() < 0.9) return { ...h, series };
          const k = int(series.entries.length);
          return { ...h, series: { entries: series.entries.map((e, i) => (i === k ? { ...e, anchor: tileOf('q', int(3)) } : e)) } };
        });
      }
    }
    expect(seen.still).toBeGreaterThan(100);
    expect(seen.moving).toBeGreaterThan(100);
  });
});
