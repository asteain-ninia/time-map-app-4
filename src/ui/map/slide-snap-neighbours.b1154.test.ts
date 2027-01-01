import { describe, expect, it, vi } from 'vitest';

import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { beginDrag, EDIT_TOOL } from '../../domain/editing';
import { createLeafFeature, withKindLabel } from '../../domain/feature';
import { asRingId, asVertexId } from '../../domain/ids';
import { projectOf } from '../../domain/persistence/fixtures';
import { timePointYear } from '../../domain/time/time-point';
import {
  DEFAULT_FILTER_STATE, KIND_LABEL_TOGGLE, setIndividualHidden, setKindLabelToggle,
} from '../discovery';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';

import * as filteredDisplay from './filtered-display';
import { createNeighboursQuery } from './slide-snap-neighbours';

const time = timePointYear(0);
const session = beginDrag({
  tool: EDIT_TOOL.VertexMove, featureId: fid('a'), vertexId: asVertexId('v-a-2'), ringId: asRingId('r-a'),
}, { lon: 20, lat: 20 });

function material(folded: boolean) {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 28, 20, 10, 10, folded ? 'n' : undefined);
  const c = leafTile('c', 38, 20, 10, 10, folded ? 'n' : undefined, [b]);
  const direct = folded ? createLeafFeature(c.feature.id, c.feature.attributes, c.feature.color, c.feature.shape,
    { parentId: fid('n'), directDomain: true }) : c.feature;
  const root = projectOf([
    history('a', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
    ...(folded ? [history('n', [{ year: 0, features: [aggregate('n')], vertices: [] }])] : []),
    history('b', [{ year: 0, features: [withKindLabel(b.feature, '州')], vertices: b.vertices }]),
    history('c', [{ year: 0, features: [direct], vertices: c.vertices }]),
  ]);
  let filter = DEFAULT_FILTER_STATE;
  let control = DEFAULT_DISPLAY_CONTROL;
  const context = { getRoot: () => root, getTime: () => time, snapWorldMargin: () => 20 };
  const query = createNeighboursQuery({
    ...context,
    getSnapDisplay: () => ({ control, filter }),
  });
  const run = () => query({ lon: 38, lat: 20 }, session);
  return {
    run, legacy: () => createNeighboursQuery(context)({ lon: 38, lat: 20 }, session),
    hide: (...ids: string[]) => { filter = ids.reduce((f, id) => setIndividualHidden(f, fid(id), true), DEFAULT_FILTER_STATE); },
    label: () => { filter = setKindLabelToggle(DEFAULT_FILTER_STATE, '州', KIND_LABEL_TOGGLE.Hide, true); },
    unfold: () => { control = { ...control, globalDepth: 1 }; },
  };
}

const idsOf = (result: ReturnType<ReturnType<typeof createNeighboursQuery>>) =>
  new Set(result.snapCandidates.map((candidate) => candidate.vertexId));

describe('B1154 吸着候補だけに表示条件を適用する', () => {
  it('共有する角は一方が表示中なら残り、どちらも非表示なら外れる。壁と多角形は同じ', () => {
    const m = material(false);
    const shown = m.run();
    expect(shown).toEqual(m.legacy());
    expect(idsOf(shown)).toEqual(new Set(['v-b-0', 'v-b-1', 'v-b-2', 'v-b-3', 'v-c-1', 'v-c-2']));
    m.hide('b');
    const partial = m.run();
    expect(idsOf(partial)).toEqual(new Set(['v-b-1', 'v-b-2', 'v-c-1', 'v-c-2']));
    m.hide('b', 'c');
    const hidden = m.run();
    expect(idsOf(hidden).size).toBe(0);
    expect(shown.edges.length).toBeGreaterThan(0);
    expect(shown.candidates.length).toBeGreaterThan(0);
    for (const result of [partial, hidden]) {
      expect(result.edges).toEqual(shown.edges);
      expect(result.candidates).toEqual(shown.candidates);
    }
    m.hide();
    expect(m.run()).toEqual(shown);
  });

  it('集約表示中も州と直轄領の角が残り、州や表示元の国を隠したときだけ外れる', () => {
    const m = material(true);
    const shown = m.run();
    expect(idsOf(shown)).toEqual(new Set(['v-b-0', 'v-b-1', 'v-b-2', 'v-b-3', 'v-c-1', 'v-c-2']));
    m.label();
    expect(idsOf(m.run())).toEqual(new Set(['v-b-1', 'v-b-2', 'v-c-1', 'v-c-2']));
    m.hide('c');
    expect(idsOf(m.run())).toEqual(new Set(['v-b-0', 'v-b-1', 'v-b-2', 'v-b-3']));
    m.hide('n');
    expect(idsOf(m.run()).size).toBe(0);
    m.hide();
    m.unfold();
    expect(m.run()).toEqual(shown);
  });

  it('表示条件と深さの同じフレームでは、作図と共有の頂点表を作り直さない', () => {
    const spy = vi.spyOn(filteredDisplay, 'vertexOwnersWithOmitted');
    try {
      const m = material(true);
      m.hide('b');
      const first = m.run();
      for (let i = 0; i < 40; i++) expect(m.run()).toEqual(first);
      expect(spy.mock.results).toHaveLength(41);
      const owners = spy.mock.results[0]!.value;
      for (const result of spy.mock.results) expect(result.value).toBe(owners);
      m.hide();
      expect(idsOf(m.run()).has(asVertexId('v-b-0'))).toBe(true);
      expect(spy.mock.results.at(-1)!.value).not.toBe(owners);
    } finally {
      spy.mockRestore();
    }
  });
});
