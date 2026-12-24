// B191: C has a continuous raw affiliation, but P already is absent at merge time.
// Distinguish absence already in the record from future existence removed by merge.
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { withName } from '../../domain/attributes';
import { aggregatesEmptiedByMove, planMergeEmptiedParents } from '../../domain/affiliation/emptied-parents';
import { applyMergeProposal } from '../../domain/editing/apply-merge-proposal';
import { FEATURE_KIND, withAttributes, withLeafShape } from '../../domain/feature';
import { asAnchorId } from '../../domain/ids';
import { b191Root, B191_CHILD, B191_NEIGHBOUR, B191_PARENT } from '../../domain/hierarchy/fixtures-b191';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import { MERGE_LATER_ANCHORS, parentNone, propertyInherit } from '../../domain/merge/decision';
import { makeIdPorts, rectLeaf } from '../../domain/merge/fixtures';
import { planMergeLater } from '../../domain/merge/later-anchors';
import { buildMergeProposal, MERGE_STATUS, mergeEndingTargets, toMergeEditProposal } from '../../domain/merge/proposal';
import { checkConsistency, manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize } from '../../domain/persistence/index';
import type { DomainProject } from '../../domain/persistence/index';
import { CAL } from '../../domain/persistence/fixtures';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import { createMergeVertexReuseCheck } from '../../domain/vertex-reuse';

import { mergeEmptiedNotice } from './merge-emptied-notice';
import { REPARENT_STRINGS } from '../reparent/strings';

const at = timePointYear(1550);
const targets = [B191_CHILD, B191_NEIGHBOUR];
const idsAt = (root: DomainProject, year: number) =>
  existingSliceAt(root.histories, timePointYear(year), CAL).features.map((f) => f.id);

function rootWithParent(returns: boolean): DomainProject {
  const base = b191Root();
  return returns
    ? base
    : { ...base, histories: base.histories.map((h) => h.featureId === B191_PARENT
        ? { ...h, series: { entries: h.series.entries.slice(0, 1) } }
        : h) };
}

function planAndApply(root: DomainProject, laterAnchors: (typeof MERGE_LATER_ANCHORS)[keyof typeof MERGE_LATER_ANCHORS]) {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const slice = existingSliceAt(root.histories, at, CAL);
  const features = slice.features;
  expect(features.find((f) => f.id === B191_PARENT)).toBeUndefined();
  expect(features.find((f) => f.id === B191_CHILD)?.parentId).toBe(B191_PARENT);
  const emptied = aggregatesEmptiedByMove(features, targets, undefined);
  expect(emptied).toEqual([]);
  const ending = mergeEndingTargets(features, targets);
  const later = planMergeLater(root.histories, targets, ending, undefined, at, laterAnchors, CAL);
  const plan = planMergeEmptiedParents(root.histories, emptied, targets, ending, undefined, at, CAL, later.leaving);
  const notice = mergeEmptiedNotice(root.histories, features, targets, undefined, laterAnchors, at, CAL);
  const proposal = buildMergeProposal({
    features,
    vertices: createVertexStore(slice.entries.flatMap((e) => [...e.vertices.byId.values()])),
    targetIds: targets,
    parentDecision: parentNone,
    propertyDecision: propertyInherit(B191_CHILD),
    ids: makeIdPorts('b191'),
    reusable: createMergeVertexReuseCheck(root.histories, at, CAL),
    laterAnchors,
  });
  expect(proposal.status).toBe(MERGE_STATUS.Proposal);
  if (proposal.status !== MERGE_STATUS.Proposal) throw new Error('merge not proposed');
  const next = applyMergeProposal(root, toMergeEditProposal(proposal.proposal, at), CAL);
  expect(checkConsistency(next, CAL).inconsistencies).toEqual([]);
  expect(idsAt(next, 1400)).toContain(B191_PARENT);
  expect(idsAt(next, 1550)).not.toContain(B191_PARENT);
  expect(idsAt(next, 1550)).toContain(proposal.proposal.resultFeatureId);
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(next))));
  expect(parsed.outcome).toBe(PARSE_OUTCOME.Ok);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('reopen failed');
  expect(projectsEqual(manifestToProject(parsed.manifest), next)).toBe(true);
  return { plan, notice, next };
}

describe('B191 — merging children while their recorded parent is absent', () => {
  it('reports removal only from the year the parent would return', () => {
    const { plan, notice, next } = planAndApply(rootWithParent(true), MERGE_LATER_ANCHORS.EndAtMerge);
    expect(plan).toEqual([{ featureId: B191_PARENT, emptiedAtStart: false,
      lost: [{ start: timePointYear(1600), end: null }], returns: [] }]);
    expect(notice).toEqual([REPARENT_STRINGS.previewEmptiedLater('上位の国', '1600年')]);
    expect(idsAt(next, 1600)).not.toContain(B191_PARENT);
  });

  it('does not report removal of a parent that was already permanently absent', () => {
    const { plan, notice, next } = planAndApply(rootWithParent(false), MERGE_LATER_ANCHORS.EndAtMerge);
    expect(plan).toEqual([]);
    expect(notice).toEqual([]);
    expect(idsAt(next, 1600)).not.toContain(B191_PARENT);
  });

  it('reports the lost portion after the old gap and return when the child reappears', () => {
    const base = b191Root();
    const root = { ...base, histories: base.histories.map((h) => {
      if (h.featureId !== B191_CHILD) return h;
      const original = h.series.entries[0]!.anchor.snapshot;
      const before = original.features[0]!;
      if (before.kind !== FEATURE_KIND.Leaf) throw new Error('C is not a leaf');
      // Later C occupies a distinct area, so its return does not require a spatial conflict decision.
      const moved = rectLeaf('c-back', 40, 10, 50, 20);
      const renamed = withLeafShape(withAttributes(before, withName(before.attributes, '戻った C')), moved.feature.shape);
      return { ...h, series: { entries: [...h.series.entries,
        createAnchorEntry(createAnchor(asAnchorId('b191-child-back'), createAnchorSnapshot([renamed], createVertexStore(moved.vertices))),
          timePointYear(1700), null)] } };
    }) };
    const { plan, notice, next } = planAndApply(root, MERGE_LATER_ANCHORS.Reappear);
    expect(plan).toEqual([{ featureId: B191_PARENT, emptiedAtStart: false,
      lost: [{ start: timePointYear(1600), end: timePointYear(1700) }], returns: [timePointYear(1700)] }]);
    expect(notice).toEqual([
      REPARENT_STRINGS.previewEmptiedLater('上位の国', '1600年'),
      REPARENT_STRINGS.previewEmptiedReturns('上位の国', '1700年'),
    ]);
    expect(idsAt(next, 1600)).not.toContain(B191_PARENT);
    expect(idsAt(next, 1700)).toContain(B191_PARENT);
    expect(idsAt(next, 1700)).toContain(B191_CHILD);
  });
});
