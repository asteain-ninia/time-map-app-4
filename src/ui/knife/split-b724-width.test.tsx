// 幅1目盛りの片も、下見だけでなく頂点を組み立てて通常の確定まで通ること（B724）。
import { describe, expect, it } from 'vitest';
import { createBasicAttributes } from '../../domain/attributes';
import { createHistory, execute, redo, undo } from '../../domain/command';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createCoordinate } from '../../domain/coordinate';
import { referencedVertexIds } from '../../domain/feature';
import { toCell } from '../../domain/geometry/quantize';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createClosedKnifeLine } from '../../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { prepareSplit } from '../../domain/knife/split-geometry';
import { serialize } from '../../domain/persistence';
import { createLiveKnifeBinding } from '../consistency-binding';
import { expectSound, face, oneYear, N, type LonLat } from '../fixtures-world-circling';
import { F, project, Y } from '../fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { splitOnScreen } from '../../test-support/screen-proposals';

const COAST: readonly LonLat[] = [[-55, 45], [-162, 30.8997], [-162, 60], [-55, 60]];
const NORTH: readonly LonLat[] = [[-162, 30.8997], [-55, 45], [65, 60], [150, 60]];
const STRIPS = [
  ['横1目盛り', [[-100, 50], [-99, 50], [-99, 50.0000001], [-100, 50.0000001]]],
  ['斜め1目盛り', [[-100, 50], [-99.97, 50.04], [-99.9699999, 50.0400003], [-99.9999999, 50.0000003]]],
  ['斜め2目盛り', [[-100, 50], [-99.97, 50.04], [-99.9699998, 50.0400006], [-99.9999998, 50.0000006]]],
] as const;

describe.each([false, true])('B724 細い片の確定（一周の輪あり=%s）', (world) => {
  it.each(STRIPS)('%sは通常の確定・取り消し・やり直しを通る', (_name, points) => {
    const a = face('A', world ? { at: NORTH, side: N } : { at: COAST });
    const root = project([oneYear(a)]);
    const at = Y(1000);
    const store = verticesAt(root, at);
    let n = 0;
    const ids = {
      nextFeatureId: () => asFeatureId('NEW1'),
      nextVertexId: () => asVertexId(`v-${String(++n)}`),
      nextRingId: () => asRingId(`r-${String(++n)}`),
    };
    const result = prepareSplit(a.feature, store, createClosedKnifeLine(points.map(([x, y]) => createCoordinate(x, y)))).result!;
    const proposal = splitOnScreen(root, at, {
      target: a.feature, store: store.byId, result, choice: createInheritanceChoiceAt(1),
      nonInherited: { attributes: createBasicAttributes('新', 0, 9999), color: a.feature.color }, ids,
    });
    const binding = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
    const done = binding.startProcess(toEditProposal(proposal, at));
    expect(done.status).toBe(PROCESS_STATUS.Committed);
    if (done.status !== PROCESS_STATUS.Committed) throw new Error('分割を確定できない');
    expectSound(done.state, root, 'A');
    // 微小な土地そのものを落としても面積の許容幅だけでは気付かないので、新しい地物の全座標も照合する。
    const made = featureByIdAt(done.state, at, F('NEW1'))!;
    const bodies = verticesAt(done.state, at).byId;
    const actual = referencedVertexIds(made).map(id => {
      const p = bodies.get(id)!.coordinate;
      return `${String(toCell(p.lon))},${String(toCell(p.lat))}`;
    }).sort();
    expect(actual).toEqual(points.map(([x, y]) => `${String(toCell(x))},${String(toCell(y))}`).sort());
    const history = execute(createHistory(root), done.command).history;
    expect(serialize(history.state)).toEqual(serialize(done.state));
    const undone = undo(history).history;
    expect(serialize(undone.state)).toEqual(serialize(root));
    expect(serialize(redo(undone).history.state)).toEqual(serialize(done.state));
  });
});
