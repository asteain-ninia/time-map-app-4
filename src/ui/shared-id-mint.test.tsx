// 追加と分割が共有する id の作り手は、プロジェクトに既にある id とも、前に作った id とも重ならない id を作る。

import { describe, expect, it } from 'vitest';

import { collectRawIds } from '../domain/promotion/materialize-over-time';

import { createSharedIdMint } from './tool-bootstraps';
import { singleAnchorHistory, squareLeaf, projectOf } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { createVertexStore } from '../domain/vertex';

function projectWithOneLeaf(): DomainProject {
  const leaf = squareLeaf('seed', '種国', 0, 0);
  return projectOf([singleAnchorHistory('seed', [leaf.feature], createVertexStore(leaf.vertices))]);
}

describe('createSharedIdMint (finding 3: single generator + reservation set)', () => {
  it('collects every feature / vertex / ring id present in the project', () => {
    const ids = collectRawIds(projectWithOneLeaf());
    // The leaf feature, its 4 vertices, its ring, plus the history featureId.
    expect(ids.has('seed')).toBe(true);
    expect(ids.has('seed-r')).toBe(true); // the ring id from squareLeaf
    expect(ids.has('seed-0')).toBe(true); // a vertex id
    expect(ids.has('seed-3')).toBe(true);
  });

  it('never reissues an id within one minter (Add+Knife share it)', () => {
    const mint = createSharedIdMint(() => projectWithOneLeaf());
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      // alternate prefixes the way add (f/v/r) and knife (f/v/r) both do
      const id = mint(i % 3 === 0 ? 'f' : i % 3 === 1 ? 'v' : 'r');
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
  });

  it('never mints an id that already exists in the loaded project', () => {
    const project = projectWithOneLeaf();
    const existing = collectRawIds(project);
    const mint = createSharedIdMint(() => project);
    for (let i = 0; i < 50; i += 1) {
      const id = mint('v');
      expect(existing.has(id)).toBe(false);
    }
  });

  it('does NOT re-scan the whole project on every mint (bughunt2 perf)', () => {
    // ルートは確定まで変わらないので、id を何度作っても走査は 1 回でよい。毎回走査すると、頂点の数 × プロジェクトの
    // 大きさの計算になる。`collectRawIds` は root.histories を読むので、読んだ回数を数えるプロキシで histories を
    // 包み、プロジェクトを走査した回数を数える。
    const project = projectWithOneLeaf();
    let histAccesses = 0;
    const counting: DomainProject = new Proxy(project, {
      get(target, prop, receiver) {
        if (prop === 'histories') histAccesses += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const mint = createSharedIdMint(() => counting);
    for (let i = 0; i < 100; i += 1) mint('v');
    // Exactly one scan for the single immutable root, not one per mint.
    expect(histAccesses).toBe(1);
  });

  it('re-scans only when the root reference changes (next commit)', () => {
    // After a commit the store hands back a NEW immutable root object, so the
    // cache must invalidate and freshly include the newly-committed ids.
    let current = projectWithOneLeaf();
    const mint = createSharedIdMint(() => current);
    // First batch over root A → one scan's worth of work, all ids disjoint.
    const batchA = [mint('v'), mint('v'), mint('f')];
    // Simulate a commit: a brand-new root object (different identity) that now
    // also contains a second leaf, so its ids must be respected too.
    const second = squareLeaf('seed2', '種国2', 10, 10);
    current = projectOf([
      ...projectWithOneLeaf().histories,
      singleAnchorHistory('seed2', [second.feature], createVertexStore(second.vertices)),
    ]);
    const existingAfterCommit = collectRawIds(current);
    const batchB = [mint('v'), mint('f'), mint('r')];
    // None of batch B may collide with the now-larger project…
    for (const id of batchB) expect(existingAfterCommit.has(id)).toBe(false);
    // …nor with anything issued in batch A (session reservation persists).
    const all = new Set([...batchA, ...batchB]);
    expect(all.size).toBe(batchA.length + batchB.length);
  });

  it('two tools sharing ONE minter produce disjoint ids (no Add/Knife collision)', () => {
    // Simulate the App wiring: a single minter handed to two bootstraps.
    const mint = createSharedIdMint(() => projectWithOneLeaf());
    const addIds = [mint('v'), mint('f'), mint('r')];
    const knifeIds = [mint('v'), mint('f'), mint('r')];
    const all = new Set([...addIds, ...knifeIds]);
    expect(all.size).toBe(addIds.length + knifeIds.length);
  });
});
