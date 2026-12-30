// B792 — 別の書類を開いたら、前の書類の地物の形を持ち続けないこと。
//
// 表示の形の控え（`display-resolution-cache.ts`）は、階層深度を戻したときに使い回すため、いま使って
// いない地物の形も残す。書類を替えると前の書類の形は二度と使わないので、`createMountRender` が捨てる。
// 画面の見た目には出ないので、ごみ集めの後に前の書類の地物が残っているかどうかで確かめる。

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import type { MutableRefObject } from 'react';
import { expect, it } from 'vitest';

import { applyAddProposal } from '../../../domain/editing/apply-add-proposal';
import { createEditProposal } from '../../../domain/consistency/index';
import { createBasicAttributes, createColorInfo } from '../../../domain/attributes';
import { createLeafFeature } from '../../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../../domain/ids';
import { createShape, createTerritoryRing } from '../../../domain/ring';
import { timePointYear } from '../../../domain/time/time-point';
import { createVertex } from '../../../domain/vertex';
import { FakeContext2D } from '../../../render/fake-canvas';
import type { AddHostPorts } from '../../add/host-ports';
import { BasemapStaging } from '../../file-ops/basemap-staging';
import { buildEmptyProject } from '../../file-ops/index';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../../state/store';

import { createMountRender } from './render';
import { buildCommittedFeatures } from '../committed-features';
import { resolveFilteredDisplay } from '../filtered-display';
import { resolveDisplayFor } from '../display-resolution-cache';
import { DEFAULT_FILTER_STATE, setIndividualHidden } from '../../discovery/index';
import type { MountDomainRoot, MountTransients } from './shared';

const YEAR = timePointYear(1000);
const ref = <T,>(current: T): MutableRefObject<T> => ({ current });
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

/** 四角い国が 1 つある書類。`name` で地物と頂点の番号を分ける。 */
function projectWithSquare(name: string): MountDomainRoot {
  const vertices = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([lon, lat], i) =>
    createVertex(asVertexId(`${name}-v${String(i)}`), { lon: lon!, lat: lat! }),
  );
  const feature = createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 900, 1100),
    createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1'),
    createShape([createTerritoryRing(asRingId(`${name}-r`), vertices.map((v) => v.id))]),
  );
  return applyAddProposal(
    buildEmptyProject() as MountDomainRoot,
    createEditProposal(feature.id, YEAR, { feature, vertices, sharedCandidateIds: new Map() }),
  );
}

async function collectGarbage(): Promise<void> {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }
}

it('書類を 20 回替えても、前の書類の地物が回数に比例して残らない', async () => {
  const ctx = new FakeContext2D();
  // 呼び出しの記録に要素を溜めないよう、`spyOn` は使わずに差し替える。
  const proto = HTMLCanvasElement.prototype;
  const { getContext, getBoundingClientRect } = proto;
  proto.getContext = (() => ctx) as unknown as typeof getContext;
  proto.getBoundingClientRect = () =>
    ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => ({}) }) as DOMRect;

  const store = createSessionStore<MountDomainRoot>({
    initialDomain: projectWithSquare('doc-0'),
    initial: { currentTime: YEAR },
  });
  const el = document.createElement('div');
  document.body.appendChild(el);
  const transients: MountTransients = {
    liveEditSession: null,
    scheduleEditPreviewRedraw: (): void => {},
    flushRedraw: (): void => {},
  };
  const render = createMountRender({
    el,
    store,
    transients,
    rendererRef: ref<AddHostPorts | null>(null),
    zoomRangeRef: ref(null),
    baseMapImageRef: ref(new Uint8Array()),
    basemapStaging: new BasemapStaging(),
    fitCameraToFeatureRef: ref(null),
    fitCameraToAllRef: ref(null),
    zoomMapRef: ref(null),
    publishCameraHooks: (): void => {},
    publishVisibleCountHook: (): void => {},
    publishFrameHook: (): void => {},
  });
  render.startRedrawScheduling();
  try {
    const opened: WeakRef<object>[] = [];
    const remember = (): void => {
      opened.push(new WeakRef(store.getState().domain.histories[0]!.series.entries[0]!.anchor.snapshot.features[0]!));
    };
    await flush();
    remember();
    // B1292: identity checks prove that the old document is removed from both LRUs
    // at the actual project-switch boundary, even when no unrelated filters evict it.
    // Keep these references only for checking whether the cache identity survives.
    (() => {
      const before = store.getState();
      const oldRoot = before.domain;
      const control = before.displayControl;
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, asFeatureId('not-in-doc'), true);
      const oldResolution = resolveDisplayFor(oldRoot, YEAR, control);
      const oldFiltered = resolveFilteredDisplay(oldResolution, filter);
      const oldCommitted = buildCommittedFeatures(oldRoot, YEAR, null, control, filter);
      expect(oldFiltered).not.toBeNull();
      expect(resolveFilteredDisplay(oldResolution, filter)).toBe(oldFiltered);
      expect(buildCommittedFeatures(oldRoot, YEAR, null, control, filter)).toBe(oldCommitted);
      store.getState().reflectLoadedProject(projectWithSquare('first-switch'), {});
      expect.soft(resolveFilteredDisplay(oldResolution, filter)).not.toBe(oldFiltered);
      expect.soft(buildCommittedFeatures(oldRoot, YEAR, null, control, filter)).not.toBe(oldCommitted);
    })();
    for (let i = 1; i <= 20; i += 1) {
      store.getState().reflectLoadedProject(projectWithSquare(`doc-${String(i)}`), {});
      store.getState().setCurrentTime(YEAR, TIME_CHANGE_SOURCE.NumericJump);
      await flush();
      remember();
    }
    await collectGarbage();
    const alive = opened.filter((r) => r.deref() !== undefined).length;
    // 件数の決まった控え（直前の 2 つの年など）が持つ分は残ってよい。開いた数に比例して残ってはいけない。
    expect(alive).toBeGreaterThanOrEqual(1);
    expect(alive).toBeLessThanOrEqual(6);
  } finally {
    render.dispose();
    proto.getContext = getContext;
    proto.getBoundingClientRect = getBoundingClientRect;
  }
});
