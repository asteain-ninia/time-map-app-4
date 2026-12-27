// 頂点の移動を、画面と同じ手順（押す・動かす・離す）で確かめる。
//
//   npx vitest run src/ui/vertex-drag.test.tsx

import { describe, expect, it } from 'vitest';

import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { face, oneYear, type LonLat } from './fixtures-world-circling';
import { Y } from './fixtures-vanish-shape';
import { TOOL_ID } from './shell/tools';

/** 東の辺が斜めの面 A と、その東の辺に頂点が 1 つ載っている三角の面 B。共有する頂点は無い。 */
const A: readonly LonLat[] = [[0, 0], [10, 0], [12, 10], [0, 10]];
const B: readonly LonLat[] = [[11, 5], [20, 2], [20, 8]];
const HANDLE_PX = 3;
/** A の外で、A を囲む四角の中にある点。A との重なりを調べる範囲に入る。 */
const AWAY: LonLat = [11.6, 2];

const rigOf = (holes: readonly LonLat[] = []): EditRig => {
  const rig = createEditRig(
    [oneYear(face('A', { at: A }, holes.length === 0 ? [] : [{ at: holes }])), oneYear(face('B', { at: B }))],
    { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 },
  );
  return rig;
};
const px = (n: number): number => n / 20;
const has = (rig: EditRig, id: string, [lon, lat]: LonLat): boolean =>
  shapesAt(rig.root, Y(1000)).get(id)!.flat().some((v) => Math.hypot(v.lon - lon, v.lat - lat) < 1e-6);

describe('隣の境に載った頂点をつかみ直す（B871）', () => {
  // ハンドルは頂点から数 px の範囲で押せるので、押した点は隣の面の側にもなる。
  it.each([['隣の面の側', -HANDLE_PX], ['頂点ちょうど', 0], ['自分の側', HANDLE_PX]])('%sを押しても、隣から離れる向きに動く', (_, dx) => {
    const rig = rigOf();
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    expect(rig.drag([11 + px(dx), 5], AWAY)).toBe('committed');
    expect(has(rig, 'B', AWAY)).toBe(true);
  });

  it('一緒に動かす頂点があっても同じ', () => {
    const rig = rigOf();
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    rig.selectVertices('B', ['v11/5', 'v20/2']);
    expect(rig.drag([11 - px(HANDLE_PX), 5], AWAY)).toBe('committed');
    expect(has(rig, 'B', AWAY)).toBe(true);
    expect(has(rig, 'B', [20.6, -1])).toBe(true);
  });

  it('外周に載った穴の頂点は、外周の外の側を押しても、内側へ動く', () => {
    const rig = rigOf([[0, 5], [4, 7], [4, 3]]);
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([-px(HANDLE_PX), 5], [2, 5])).toBe('committed');
    expect(has(rig, 'A', [2, 5])).toBe(true);
  });
});
