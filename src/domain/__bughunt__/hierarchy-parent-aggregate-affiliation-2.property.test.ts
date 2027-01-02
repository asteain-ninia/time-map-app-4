// hierarchy-parent-aggregate-affiliation の検査 2/4。全体の説明と共有の生成器は hierarchy-parent-aggregate-affiliation.arbitraries.ts。
// ファイル単位でしか並列に分配されないので割ってある（開発ガイド §1.12）。

import fc from 'fast-check';
import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';
import { type Feature } from '../feature';
import { asAnchorId, type FeatureId } from '../ids';
import { buildForest, directChildIds } from '../hierarchy/forest';
import { derivedDepths } from '../hierarchy/depth';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { areasEqualWithinTolerance } from '../hierarchy/fixtures-area-equality';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { parentExisting } from '../affiliation/decision';
import { AFFILIATION_REJECT, isLegalNewParent } from '../affiliation/candidates';
import { createIdGeneratorState } from '../id-generator';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { applyPastEdit, normalizeSeries, resolveAt } from '../anchor-series';
import { timePointYear } from '../time/time-point';
import {
  type AffState,
  CAL,
  CANDIDATE_REJECTS,
  SEED3,
  SEED4,
  type StackFrame,
  affCmd2Arb,
  affCmdArb,
  affiliationSwapCommand,
  applyAffCmd,
  applyAffCmd2,
  assertAscendingUnique,
  assertFeatureSetInvariants,
  deepForestArb,
  descendantIds,
  descendantLeaves,
  featuresEqual,
  hetForestArb,
  makeNow,
  pick,
  snapshotEntry,
  store,
  storeWithProposalVertices,
  validForestArb,
  committedFeatures,
  vacatedIds,
  survivedIds,
} from './hierarchy-parent-aggregate-affiliation.arbitraries';

describe(`affiliation — picker ⇔ confirm single-source (seed=${SEED3})`, () => {
  it('listed candidates never trip a candidate-predicate rejection; hidden ones never commit', () => {
    fc.assert(
      fc.property(validForestArb(), fc.nat(), (initial, targetWhich) => {
        const st: AffState = {
          features: [...initial.features],
          store: store(initial),
          idCounter: 700,
        };
        const forest = buildForest(st.features);
        const allIds = st.features.map((f) => f.id);
        const target = pick(allIds, targetWhich);
        if (target === undefined) return;

        for (const cand of st.features.map((f) => f.id)) {
          const verdict = isLegalNewParent(forest, target, cand);

          const idState = createIdGeneratorState(0, st.idCounter);
          const result = buildAffiliationProposalForTargets(
            st.features,
            [target],
            parentExisting(cand),
            { idState, now: makeNow(1), vertexStore: st.store },
          );

          if (verdict.ok) {
            if (result.status !== 'proposal') {
              expect(
                CANDIDATE_REJECTS.has(result.kind),
                `listed candidate ${cand} rejected by candidate predicate: ${result.kind}`,
              ).toBe(false);
            } else {
              assertFeatureSetInvariants(
              committedFeatures(result.proposal),
              storeWithProposalVertices(st.store, result.proposal),
            );
            }
          } else {
            expect(
              result.status,
              `hidden candidate ${cand} committed (back-door)`,
            ).not.toBe('proposal');
          }
        }
      }),
      { seed: SEED3, numRuns: 400 },
    );
  });
});

// resolveAt / applyPastEdit: snapshots never set a bounded end, so an entry is
// present at its own start.

describe(`affiliation — resolveAt coherence + applyPastEdit identity (seed=${SEED3})`, () => {
  it('resolveAt agrees with ascending order; applyPastEdit replace/insert behave', () => {
    fc.assert(
      fc.property(
        validForestArb(),
        fc.array(affCmdArb, { minLength: 0, maxLength: 6 }),
        (initial, cmds) => {
          let st: AffState = {
            features: [...initial.features],
            store: store(initial),
            idCounter: 800,
          };
          const entries = [snapshotEntry(st.features, st.store, 0)];
          let idx = 1;
          for (const cmd of cmds) {
            const applied = applyAffCmd(st, cmd);
            if (applied === undefined) continue;
            st = applied.next;
            entries.push(snapshotEntry(st.features, st.store, idx));
            idx += 1;
          }
          const series = normalizeSeries(entries, CAL);
          assertAscendingUnique(series);

          for (const e of series.entries) {
            const r = resolveAt(series, e.start, CAL);
            expect(r.kind, `resolveAt absent at own start ${e.start.year}`).toBe('present');
            if (r.kind === 'present') {
              expect(r.entry.anchor.id, 'resolveAt returned wrong entry').toBe(e.anchor.id);
            }
          }

          const firstStart = series.entries[0]!.start.year;
          const before = resolveAt(series, timePointYear(firstStart - 1), CAL);
          expect(before.kind, 'resolveAt before first start not absent').toBe('absent');

          const targetEntry = series.entries[0]!;
          const replSnap = createAnchorSnapshot(st.features, st.store);
          const makeRepl = () => createAnchor(targetEntry.anchor.id, replSnap);
          const afterReplace = applyPastEdit(series, targetEntry.start, makeRepl, CAL, 'userEdit');
          expect(afterReplace.entries.length, 'applyPastEdit replace changed count').toBe(
            series.entries.length,
          );
          assertAscendingUnique(afterReplace);
          const afterReplace2 = applyPastEdit(afterReplace, targetEntry.start, makeRepl, CAL, 'userEdit');
          expect(afterReplace2.entries.length, 'applyPastEdit replace not idempotent').toBe(
            afterReplace.entries.length,
          );

          const lastStart = series.entries[series.entries.length - 1]!.start.year;
          const newStart = timePointYear(lastStart + 100);
          const newAnchorId = asAnchorId(`a-new-${idx}`);
          const insSnap = createAnchorSnapshot(st.features, st.store);
          const afterInsert = applyPastEdit(
            series,
            newStart,
            () => createAnchor(newAnchorId, insSnap),
            CAL, 'userEdit',
          );
          expect(afterInsert.entries.length, 'applyPastEdit insert did not add one').toBe(
            series.entries.length + 1,
          );
          assertAscendingUnique(afterInsert);
          const resolvedNew = resolveAt(afterInsert, newStart, CAL);
          expect(resolvedNew.kind).toBe('present');
          if (resolvedNew.kind === 'present') {
            expect(resolvedNew.entry.anchor.id, 'inserted anchor not effective at its start').toBe(
              newAnchorId,
            );
          }
        },
      ),
      { seed: SEED3, numRuns: 400 },
    );
  });
});

// Federate roots under a new common top, then de-federate every original target
// back to `none`; the federation root disappears once it loses all sub-regions.

describe(`affiliation — federate ∘ de-federate inverse (seed=${SEED3})`, () => {
  it('federating 2 roots then de-federating each to none restores all to top-level', () => {
    fc.assert(
      fc.property(validForestArb(), fc.nat(), fc.nat(), (initial, aWhich, bWhich) => {
        let st: AffState = {
          features: [...initial.features],
          store: store(initial),
          idCounter: 900,
        };
        // Compatible periods keep the federation's existence guard from rejecting the setup.
        const roots = st.features.filter((f) => f.parentId === undefined);
        if (roots.length < 2) return;
        const a = roots[aWhich % roots.length]!;
        const bCandidates = roots.filter(
          (r) =>
            r.id !== a.id &&
            r.attributes.startYear <= a.attributes.endYear &&
            a.attributes.startYear <= r.attributes.endYear,
        );
        if (bCandidates.length === 0) return;
        const b = bCandidates[bWhich % bCandidates.length]!;

        // Remember the leaves under each root (federate expands aggregates to leaves).
        const forest0 = buildForest(st.features);
        const targetLeaves = [
          ...directChildIds(forest0, a.id),
          ...directChildIds(forest0, b.id),
        ];
        if (targetLeaves.length < 2) return;

        const fed = applyAffCmd(st, {
          t: 'federate',
          aWhich: st.features.indexOf(a),
          bWhich: st.features.indexOf(b),
          cWhich: st.features.indexOf(a), // dedup collapses to {a,b}.
        });
        if (fed === undefined) return;
        st = fed.next;
        assertFeatureSetInvariants(st.features, st.store);
        expect(fed.proposal.createdIds.length, 'federate minted no root').toBeGreaterThan(0);
        const fedRoot = fed.proposal.createdIds[fed.proposal.createdIds.length - 1]!;
        for (const lid of targetLeaves) {
          const lf = st.features.find((f) => f.id === lid);
          expect(lf, `leaf ${lid} vanished after federate`).toBeDefined();
        }

        for (const lid of targetLeaves) {
          const idx = st.features.findIndex((f) => f.id === lid);
          if (idx < 0) continue;
          const back = applyAffCmd(st, { t: 'none', targetWhich: idx });
          if (back === undefined) continue;
          st = back.next;
          assertFeatureSetInvariants(st.features, st.store);
        }

        for (const lid of targetLeaves) {
          const lf = st.features.find((f) => f.id === lid);
          expect(lf, `leaf ${lid} missing after de-federate`).toBeDefined();
          expect(lf?.parentId, `leaf ${lid} still parented after de-federate`).toBe(undefined);
        }
        const rootStillThere = st.features.some((f) => f.id === fedRoot);
        expect(rootStillThere, 'federation root lingered as empty aggregate').toBe(false);
      }),
      { seed: SEED3, numRuns: 400 },
    );
  });
});

// Het model: per-leaf independent periods. Commit-first: a committed parent
// must have been a listed candidate.

describe(`affiliation — committed parent was always a listed candidate (seed=${SEED3})`, () => {
  it('het model: every committed existing-parent was a picker candidate', () => {
    fc.assert(
      fc.property(hetForestArb(), fc.nat(), fc.nat(), (initial, targetWhich, parentWhich) => {
        const st: AffState = {
          features: [...initial.features],
          store: store(initial),
          idCounter: 5000,
        };
        const forest = buildForest(st.features);
        const allIds = st.features.map((f) => f.id);
        const target = pick(allIds, targetWhich);
        const parent = pick(allIds, parentWhich);
        if (target === undefined || parent === undefined) return;
        // Keep the picker contract exact: single-target (skip aggregate targets).
        if (directChildIds(forest, target).length > 0) return;

        const idState = createIdGeneratorState(0, st.idCounter);
        const result = buildAffiliationProposalForTargets(
          st.features,
          [target],
          parentExisting(parent),
          { idState, now: makeNow(1), vertexStore: st.store },
        );

        if (result.status === 'proposal') {
          expect(
            isLegalNewParent(forest, target, parent).ok,
            `committed existing-parent ${parent} was NOT a listed candidate (back-door)`,
          ).toBe(true);
          assertFeatureSetInvariants(
              committedFeatures(result.proposal),
              storeWithProposalVertices(st.store, result.proposal),
            );
        }
      }),
      { seed: SEED3, numRuns: 500 },
    );
  });
});

describe(`affiliation — deep 3-level invariants + subtree integrity (seed=${SEED4})`, () => {
  it('every invariant after every committed command; aggregate targets re-parent whole subtree', () => {
    fc.assert(
      fc.property(
        deepForestArb(),
        fc.array(affCmd2Arb, { minLength: 0, maxLength: 12 }),
        (initial, cmds) => {
          let st: AffState = {
            features: [...initial.features],
            store: store(initial),
            idCounter: 6000,
          };
          assertFeatureSetInvariants(st.features, st.store);

          for (const cmd of cmds) {
            const allIds = st.features.map((f) => f.id);
            let targetLeavesBefore: Set<FeatureId> | undefined;
            let targetId: FeatureId | undefined;
            if (cmd.t === 'existing' || cmd.t === 'none') {
              targetId = pick(allIds, cmd.targetWhich);
              if (targetId !== undefined) {
                targetLeavesBefore = descendantLeaves(st.features, targetId);
              }
            }

            const applied = applyAffCmd2(st, cmd);
            if (applied === undefined) continue;
            assertFeatureSetInvariants(applied.next.features, applied.next.store);

            const present = new Set(applied.next.features.map((f) => f.id));
            for (const id of survivedIds(applied.proposal)) {
              expect(present.has(id), `survivedTouched ${id} missing`).toBe(true);
            }
            for (const id of applied.proposal.createdIds) {
              expect(present.has(id), `created ${id} missing`).toBe(true);
            }
            for (const id of vacatedIds(applied.proposal)) {
              expect(present.has(id), `deleted ${id} still present`).toBe(false);
            }

            // Subtree integrity: an aggregate moves with all its sub-regions, so every
            // leaf under it before the command survives.
            if (
              targetId !== undefined &&
              targetLeavesBefore !== undefined &&
              targetLeavesBefore.size > 0 &&
              // Only when a leaf is not the target itself.
              !(targetLeavesBefore.size === 1 && targetLeavesBefore.has(targetId))
            ) {
              for (const lid of targetLeavesBefore) {
                expect(
                  present.has(lid),
                  `subtree leaf ${lid} vanished after re-parenting aggregate ${targetId}`,
                ).toBe(true);
              }
            }

            st = applied.next;
          }
        },
      ),
      { seed: SEED4, numRuns: 500 },
    );
  });
});

describe(`affiliation — full undo-stack rewind == identity (seed=${SEED4})`, () => {
  it('a sequence of commands rewinds exactly to the original baseline', () => {
    fc.assert(
      fc.property(
        deepForestArb(),
        fc.array(affCmd2Arb, { minLength: 1, maxLength: 8 }),
        (initial, cmds) => {
          const original: readonly Feature[] = [...initial.features];
          let st: AffState = {
            features: original,
            store: store(initial),
            idCounter: 7000,
          };
          const stack: StackFrame[] = [];

          for (const cmd of cmds) {
            const applied = applyAffCmd2(st, cmd);
            if (applied === undefined) continue;
            const preState = st.features;
            const command = affiliationSwapCommand(preState, applied.proposal);
            const exec = command.execute(preState);
            expect(
              featuresEqual(exec.state, committedFeatures(applied.proposal)),
              'execute != committedFeatures(proposal)',
            ).toBe(true);
            stack.push({ command, preState, postState: exec.state });
            st = { ...applied.next, features: exec.state };
          }

          if (stack.length === 0) return; // nothing committed: trivially identity.

          let cur: readonly Feature[] = stack[stack.length - 1]!.postState;
          for (let i = stack.length - 1; i >= 0; i -= 1) {
            const frame = stack[i]!;
            expect(
              featuresEqual(cur, frame.postState),
              `pre-undo state drift at frame ${i}`,
            ).toBe(true);
            const undone = frame.command.undo(cur);
            expect(
              featuresEqual(undone.state, frame.preState),
              `undo at frame ${i} != its preState`,
            ).toBe(true);
            cur = undone.state;
          }

          expect(featuresEqual(cur, original), 'full rewind != original baseline').toBe(true);
          expect(cur.length).toBe(original.length);

          // Redo reproduces the final committed set without re-minting ids.
          const finalPost = stack[stack.length - 1]!.postState;
          let fwd: readonly Feature[] = cur;
          for (const frame of stack) {
            fwd = frame.command.redo(fwd).state;
          }
          expect(featuresEqual(fwd, finalPost), 'full redo != final committed set').toBe(true);
        },
      ),
      { seed: SEED4, numRuns: 500 },
    );
  });
});

// 移すのは選んだ集約地物そのものなので、最上位になり、その下位領域は集約地物の下に残る。

describe(`affiliation — de-nest intermediate aggregate to top-level (seed=${SEED4})`, () => {
  it('none on a sub-aggregate makes it top-level with its children still under it', () => {
    fc.assert(
      fc.property(deepForestArb(), fc.nat(), (initial, subWhich) => {
        const st: AffState = {
          features: [...initial.features],
          store: store(initial),
          idCounter: 8000,
        };
        const forest0 = buildForest(st.features);
        const subAggs = st.features.filter(
          (f) =>
            f.parentId !== undefined &&
            f.kind === 'aggregate' &&
            directChildIds(forest0, f.id).length > 0,
        );
        if (subAggs.length === 0) return;
        const sub = subAggs[subWhich % subAggs.length]!;
        const leavesBefore = descendantLeaves(st.features, sub.id);
        const childrenBefore = directChildIds(forest0, sub.id);

        const applied = applyAffCmd(st, {
          t: 'none',
          targetWhich: st.features.indexOf(sub),
        });
        if (applied === undefined) return; // a legitimate rejection (rare); skip.
        const next = applied.next;
        assertFeatureSetInvariants(next.features, next.store);

        const moved = next.features.find((f) => f.id === sub.id);
        expect(moved, `sub-aggregate ${sub.id} vanished`).toBeDefined();
        expect(moved?.parentId, `sub-aggregate ${sub.id} not top-level after none`).toBe(undefined);
        expect([...directChildIds(buildForest(next.features), sub.id)].sort()).toEqual([...childrenBefore].sort());
        expect(descendantLeaves(next.features, sub.id)).toEqual(leavesBefore);
      }),
      { seed: SEED4, numRuns: 400 },
    );
  });
});

// Re-parenting X under its descendant D would create a cycle; the guard
// (isLegalNewParent) must reject it with the Cycle reason.

describe(`affiliation — cycle attempts are always rejected (seed=${SEED4})`, () => {
  it('re-parenting a feature under any of its descendants never commits', () => {
    fc.assert(
      fc.property(deepForestArb(), fc.nat(), fc.nat(), (initial, xWhich, dWhich) => {
        const st: AffState = {
          features: [...initial.features],
          store: store(initial),
          idCounter: 9000,
        };
        const withDesc = st.features.filter(
          (f) => descendantIds(st.features, f.id).size > 0,
        );
        if (withDesc.length === 0) return;
        const x = withDesc[xWhich % withDesc.length]!;
        const descs = [...descendantIds(st.features, x.id)];
        const d = descs[dWhich % descs.length]!;

        const idState = createIdGeneratorState(0, st.idCounter);
        const result = buildAffiliationProposalForTargets(
          st.features,
          [x.id],
          parentExisting(d),
          { idState, now: makeNow(1), vertexStore: st.store },
        );

        expect(
          result.status,
          `cycle commit: re-parented ${x.id} under its descendant ${d}`,
        ).not.toBe('proposal');

        // 移すのは X そのものなので、子孫の下へ入れる操作は常に循環として拒否される。
        if (result.status === 'rejected') expect(result.kind).toBe(AFFILIATION_REJECT.Cycle);
      }),
      { seed: SEED4, numRuns: 600 },
    );
  });
});

// 3-level model: nested aggregates exercise an aggregate whose own children
// are aggregates.

describe(`affiliation — deep save∘load identity (depths) (seed=${SEED4})`, () => {
  it('JSON round-trip preserves features, derived areas AND depths', () => {
    fc.assert(
      fc.property(
        deepForestArb(),
        fc.array(affCmd2Arb, { minLength: 0, maxLength: 10 }),
        (initial, cmds) => {
          let st: AffState = {
            features: [...initial.features],
            store: store(initial),
            idCounter: 10000,
          };
          for (const cmd of cmds) {
            const applied = applyAffCmd2(st, cmd);
            if (applied !== undefined) st = applied.next;
          }
          const parsed = JSON.parse(JSON.stringify(st.features)) as Feature[];
          expect(featuresEqual(parsed, st.features)).toBe(true);

          const f0 = buildForest(st.features);
          const f1 = buildForest(parsed);
          const d0 = derivedDepths(f0);
          const d1 = derivedDepths(f1);
          for (const f of st.features) {
            expect(d1.get(f.id), `depth drift on ${f.id}`).toBe(d0.get(f.id));
            const a = resolveFeatureArea(f0, st.store, f.id);
            const b = resolveFeatureArea(f1, st.store, f.id);
            expect(a.status).toBe(b.status);
            if (a.status === 'ok' && b.status === 'ok') {
              expect(areasEqualWithinTolerance(a.area, b.area)).toBe(true);
            }
          }
        },
      ),
      { seed: SEED4, numRuns: 300 },
    );
  });
});
