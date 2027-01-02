// 乱数の操作列の検査で使う、1 手ぶんの確定処理。画面と同じまとめ方で命令を組み立て、画面は
// 描かない。新しい番号は手の番号（`step`）から作るため、同じ手を別の記録に適用しても同じ
// 番号になる。

import { parentCreate, parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { type Command } from '../domain/command/index';
import { createEditProposal, PROCESS_STATUS, REJECTION_KIND, type Conflict, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, withAttributes, withColor, withLeafShape, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { RING_ADD_MODE } from '../domain/ring-edit/auto-mode';
import { addRing, deleteHoleRing, RING_COMMAND_STATUS, RING_DELETE_OUTCOME } from '../domain/ring-edit/commands';
import { snapshotForLeaf } from '../domain/ring-edit/confirm';
import { createShape, createTerritoryRing, RING_KIND, withRingVertexIds } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { storedCoordinate } from '../domain/geo/seam';
import { createVertex } from '../domain/vertex';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal as toSplitEditProposal } from '../domain/knife/proposal';
import { prepareSplit } from '../domain/knife/split-geometry';
import { DRILL_STATUS } from '../domain/drill/drill';
import { toEditProposal as toDrillEditProposal } from '../domain/drill/proposal';
import { MERGE_STATUS, propertyNew, toMergeEditProposal } from '../domain/merge/index';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveDrillBinding, createLiveEditBinding, createLiveKnifeBinding, createLiveMergeBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from '../ui/consistency-binding';
import { createLiveIntervalBinding } from '../ui/consistency-interval-binding';
import type { DomainRoot } from '../ui/consistency-context';
import { tryCreateDeleteFeatureCommandForRoot } from '../ui/delete-feature-command';
import { existingFeaturesAt, featuresAt, verticesAt } from '../ui/live-lookup';
import { buildSetEndIntent } from '../ui/property/index';
import { UI_COMMAND_LABEL } from '../ui/shell/command-result';
import { buildVertexDeletePlan } from '../ui/vertex-delete';
import { applyToEnd } from './apply-to-end';
import { drillOnScreen, mergeOnScreen, splitOnScreen } from './screen-proposals';

const y = timePointYear;
const color = createColorInfo(false, '#101010', '#202020', '#303030');
export const kinds = ['add', 'rename', 'move', 'insert', 'deleteVertex', 'hole', 'deleteHole', 'extend', 'group', 'detach', 'deleteFeature'] as const;
export const longKinds = [...kinds, 'split', 'drill', 'merge'] as const;
/** 隣の地物と重なる追加と、色の変更も含めた全部。 */
export const allKinds = [...longKinds, 'overlap', 'recolor'] as const;
export type Kind = typeof allKinds[number];
export type Op = { kind: Kind; target: number; year: number };
function access(root: DomainRoot, step: number) {
  let n = 0;
  return {
    getRoot: () => root,
    nextFeatureId: () => asFeatureId(`q16-${step}-f-${++n}`),
    nextVertexId: () => asVertexId(`q16-${step}-v-${++n}`),
    nextRingId: () => asRingId(`q16-${step}-r-${++n}`),
  };
}

/** `asked` は、確定までに聞かれた重なり（聞かれた順）。 */
export type Prepared = { command: Command<DomainRoot>; preview?: DomainRoot; asked?: readonly Conflict[] };
function committed(result: ProcessResult<DomainRoot>): Prepared | undefined {
  if (result.status === PROCESS_STATUS.Rejected && result.kind === REJECTION_KIND.Internal) {
    throw new Error(`unexpected internal rejection: ${result.message}`);
  }
  if (result.status !== PROCESS_STATUS.Committed) return undefined;
  return { command: result.command, preview: result.state };
}
export function add(root: DomainRoot, step: number, year: number): Prepared | undefined {
  const id = asFeatureId(`q16-face-${step}`);
  // Each add has a private 12-degree cell. No hidden collision resolver or
  // generated random GUID is involved; all generated IDs are step-qualified.
  const x = -150 + (step % 24) * 12;
  const lat = step < 24 ? -50 : -20;
  const ids = access(root, step);
  const vertices = [[x, lat], [x + 8, lat], [x + 8, lat + 8], [x, lat + 8]].map(([lon, phi]) =>
    createVertex(ids.nextVertexId(), createCoordinate(lon!, phi!)));
  const feature = createLeafFeature(id, createBasicAttributes(id, year, year), color,
    createShape([createTerritoryRing(ids.nextRingId(), vertices.map(v => v.id))]));
  return committed(createLiveAddBinding(ids).startProcess(createEditProposal(id, y(year), {
    feature, vertices, sharedCandidateIds: new Map(),
  })));
}

/** 競合を画面と同じ束ねで明示的に解く。取り消された操作や拒否された操作は確定数に入れない。 */
export function settle(result: ProcessResult<DomainRoot>, resolve: (decisions: readonly Resolution[]) => ProcessResult<DomainRoot>, edited: readonly FeatureId[], keepEdited: boolean): Prepared | undefined {
  const asked: Conflict[] = [];
  for (let i = 0; result.status === PROCESS_STATUS.ConflictsPending && i < 8; i++) {
    asked.push(...result.conflicts);
    result = resolve(result.conflicts.map(c => {
      const aWins = edited.includes(c.a.featureId) === keepEdited;
      return { conflictId: c.id, priorityFeatureId: aWins ? c.a.featureId : c.b.featureId, adjustFeatureId: aWins ? c.b.featureId : c.a.featureId };
    }));
  }
  const done = committed(result);
  return done === undefined ? undefined : { ...done, asked };
}

export function prepare(root: DomainRoot, op: Op, step: number): Prepared | undefined {
  if (op.kind === 'add') return add(root, step, op.year);
  const choices = featuresAt(root, y(op.year)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
  // 穴を削除する操作では、穴を持つ面がその年に残っていれば必ずそれを選ぶ。対象の位置から順に
  // 探すので、対象自体が穴を持っていればそのまま選ばれる。穴を持つ面が無ければ、従来どおり対象を
  // 選んで不成立になる。
  const feature = op.kind === 'deleteHole'
    ? choices.map((_, i) => choices[(op.target + i) % choices.length]!)
      .find((f) => f.shape.rings.some((r) => r.kind === RING_KIND.Hole)) ?? choices[op.target % choices.length]
    : choices[op.target % choices.length];
  if (feature === undefined) return undefined;
  const ids = access(root, step);
  const store = verticesAt(root, y(op.year));
  const ring = feature.shape.rings.find(r => r.kind === RING_KIND.Territory)!;
  const edit = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
  const proposal = (snapshot: Parameters<typeof edit.startProcess>[0]['snapshot']) =>
    createEditProposal(feature.id, y(op.year), snapshot);
  switch (op.kind) {
    case 'split':
    case 'drill': {
      const coords = referencedVertexIds(feature).map(id => store.byId.get(id)!.coordinate);
      const west = Math.min(...coords.map(c => c.lon)), east = Math.max(...coords.map(c => c.lon));
      const south = Math.min(...coords.map(c => c.lat)), north = Math.max(...coords.map(c => c.lat));
      if (west >= east || south >= north) return undefined;
      const at = y(op.year);
      const properties = { attributes: createBasicAttributes(`${op.kind}-${step}`, op.year, op.year), color };
      if (op.kind === 'split') {
        const x = west + (east - west) / 2, phi = south + (north - south) / 2;
        const line = createOpenKnifeLine(step % 2 === 0
          ? [createCoordinate(x, south - 1), createCoordinate(x, north + 1)]
          : [createCoordinate(west - 1, phi), createCoordinate(east + 1, phi)]);
        const divided = prepareSplit(feature, store, line).result;
        if (divided === undefined) return undefined;
        const split = splitOnScreen(root, at, { target: feature, store: store.byId, result: divided,
          choice: createInheritanceChoiceAt(0), nonInherited: properties, ids });
        const planned = toSplitEditProposal(split, at);
        const binding = createLiveKnifeBinding(ids);
        return settle(binding.startProcess(planned), applyToEnd(binding, planned), split.newFeatures.map(f => f.id), step % 2 === 0);
      }
      const x = (west + east) / 2, phi = (south + north) / 2;
      const r = Math.min(east - west, north - south) * 0.15;
      const region = [[x-r, phi-r], [x+r, phi-r], [x+r, phi+r], [x-r, phi+r]]
        .map(([lon, lat]) => createCoordinate(lon!, lat!));
      const drilled = drillOnScreen(root, { target: feature, store, region, editBaseTime: at, newProperties: properties, ids });
      if (drilled.status !== DRILL_STATUS.Drilled) return undefined;
      const planned = toDrillEditProposal(drilled.proposal, drilled.anchorTime);
      const binding = createLiveDrillBinding(ids);
      return settle(binding.startProcess(planned), applyToEnd(binding, planned), [drilled.proposal.newFeature.id], step % 2 === 0);
    }
    case 'merge': {
      const mine = new Set(referencedVertexIds(feature));
      const others = choices.filter(f => f.id !== feature.id);
      const neighbors = others.filter(f => referencedVertexIds(f).some(id => mine.has(id)));
      const other = (neighbors.length > 0 ? neighbors : others)[0];
      if (other === undefined) return undefined;
      const at = y(op.year);
      const merged = mergeOnScreen(root, at, { features: existingFeaturesAt(root, at), vertices: store,
        targetIds: [feature.id, other.id], parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes(`merge-${step}`, op.year, op.year), color }), ids });
      if (merged.status !== MERGE_STATUS.Proposal) return undefined;
      const planned = toMergeEditProposal(merged.proposal, at);
      const binding = createLiveMergeBinding(ids);
      return settle(binding.startProcess(planned), applyToEnd(binding, planned), [merged.proposal.resultFeatureId], step % 2 === 0);
    }
    case 'rename': {
      const attrs = { ...feature.attributes, name: `q16-name-${step}` };
      return committed(createLiveEditBinding(ids, UI_COMMAND_LABEL.Edit).startProcess(proposal({
        feature: withAttributes(feature, attrs), vertices: [],
      })));
    }
    case 'recolor': {
      const next = createColorInfo(step % 2 === 0, `#${String(100000 + step)}`, '#202020', '#303030');
      return committed(createLiveEditBinding(ids, UI_COMMAND_LABEL.Edit).startProcess(proposal({
        feature: withColor(feature, next), vertices: [],
      })));
    }
    case 'overlap': {
      // 最初の角を中心にした四角形を追加し、重なりを解決する。どちらを残すかは操作番号の偶奇で切り
      // 替える。
      const c = store.byId.get(ring.vertexIds[0]!)!.coordinate;
      const added = asFeatureId(`q16-over-${step}`);
      const corners = [[-2, -2], [3, -2], [3, 3], [-2, 3]].map(([dx, dy]) =>
        createVertex(ids.nextVertexId(), storedCoordinate(createCoordinate(c.lon + dx!, c.lat + dy!))));
      const face = createLeafFeature(added, createBasicAttributes(added, op.year, op.year), color,
        createShape([createTerritoryRing(ids.nextRingId(), corners.map(v => v.id))]));
      const planned = createEditProposal(added, y(op.year), { feature: face, vertices: corners, sharedCandidateIds: new Map() });
      const binding = createLiveAddBinding(ids);
      return settle(binding.startProcess(planned), applyToEnd(binding, planned), [added], step % 2 === 0);
    }
    case 'move': {
      const from = ring.vertexIds[0]!;
      const c = store.byId.get(from)!.coordinate;
      const next = createVertex(ids.nextVertexId(), storedCoordinate(createCoordinate(c.lon + 0.01, c.lat + 0.01)));
      return committed(edit.startProcess(proposal({
        feature, vertices: [next], movedVertexRenames: new Map([[from, next.id]]),
      })));
    }
    case 'insert': {
      const [start, end] = ring.vertexIds;
      const a = store.byId.get(start!)!.coordinate;
      const b = store.byId.get(end!)!.coordinate;
      const mid = createVertex(ids.nextVertexId(), storedCoordinate(createCoordinate((a.lon + b.lon) / 2, (a.lat + b.lat) / 2)));
      const nextRing = withRingVertexIds(ring, [start!, mid.id, ...ring.vertexIds.slice(1)]);
      return committed(edit.startProcess(proposal({
        feature: withLeafShape(feature, createShape(feature.shape.rings.map(r => r.id === ring.id ? nextRing : r))),
        vertices: [mid], edgeInsert: { startVertexId: start!, endVertexId: end!, vertexId: mid.id },
      })));
    }
    case 'deleteVertex': {
      if (ring.vertexIds.length <= 4) return undefined;
      const plan = buildVertexDeletePlan({ getRoot: () => root, getTime: () => y(op.year) },
        { ownerFeatureId: feature.id, vertexIds: new Set([ring.vertexIds[1]!]) });
      return plan?.kind === 'survive'
        ? committed(createVertexDeleteBinding(ids).startProcess(proposal(plan.snapshot))) : undefined;
    }
    case 'hole': {
      if (feature.shape.rings.some(r => r.kind === RING_KIND.Hole)) return undefined;
      const coordinates = ring.vertexIds.map(id => store.byId.get(id)!.coordinate);
      const x = Math.min(...coordinates.map(c => c.lon)) + 2;
      const lat = Math.min(...coordinates.map(c => c.lat)) + 2;
      const hole = addRing(feature, RING_ADD_MODE.Hole, [[x, lat], [x + 2, lat], [x + 2, lat + 2], [x, lat + 2]]
        .map(([lon, phi]) => createCoordinate(lon!, phi!)), store, ids);
      return hole.status === RING_COMMAND_STATUS.Ok
        ? committed(edit.startProcess(proposal(snapshotForLeaf(hole.feature, hole.vertices)))) : undefined;
    }
    case 'deleteHole': {
      const hole = feature.shape.rings.find(r => r.kind === RING_KIND.Hole);
      if (hole === undefined) return undefined;
      const result = deleteHoleRing(feature, hole.id, store);
      if (result.kind !== RING_DELETE_OUTCOME.FeatureSurvives) return undefined;
      // 穴の中に別の地物があると、穴を消した面と重なるため確認が求められる。画面と同じく競合を
      // 解決して確定する。
      const planned = proposal(snapshotForLeaf(result.feature, []));
      return settle(edit.startProcess(planned), applyToEnd(edit, planned), [feature.id], step % 2 === 0);
    }
    case 'extend': {
      const history = root.histories.find(h => h.featureId === feature.id)!;
      const last = history.series.entries.at(-1)!;
      const result = createLiveIntervalBinding(ids).start(buildSetEndIntent(feature.id, last.anchor.id, y(1040 + step)));
      return result.ok ? committed(result.result) : undefined;
    }
    case 'group':
    case 'detach': {
      const other = choices.find(f => f.id !== feature.id && f.parentId === undefined);
      if (op.kind === 'group' && (other === undefined || feature.parentId !== undefined)) return undefined;
      if (op.kind === 'detach' && feature.parentId === undefined) return undefined;
      const planned = buildAffiliationProposalForTargets(
        existingFeaturesAt(root, y(op.year)),
        op.kind === 'group' ? [feature.id, other!.id] : [feature.id],
        op.kind === 'group' ? parentCreate({ name: `q16-group-${step}` }, parentNone) : parentNone,
        { idState: createIdGeneratorState(step, 0), now: () => step, vertexStore: store },
      );
      if (planned.status !== 'proposal') return undefined;
      return committed(createLiveAffiliationBinding(ids).startProcess(toAffiliationEditProposal(planned.proposal, y(op.year))));
    }
    case 'deleteFeature': {
      const result = tryCreateDeleteFeatureCommandForRoot(root, feature.id);
      if (result.kind === 'refused') throw new Error(`delete command unexpectedly refused: ${result.message}`);
      return result.kind === 'ready' ? { command: result.command } : undefined;
    }
  }
}
