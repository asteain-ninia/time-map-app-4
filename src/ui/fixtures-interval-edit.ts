// 存続期間の編集と所属変更・追加・形の編集を、画面と同じ束ねで確定し、年ごとの姿を読む部品。
// 束ねを読み込むので、記録だけを見る検査は `fixtures-records.ts` を使う。

import { expect } from 'vitest';

import { parentExisting, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, type Feature } from '../domain/feature';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { checkConsistency, checkHierarchyOverTime } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { projectsEqual, type FeatureHistory } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';

import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveShapeEditBinding,
} from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { accessOf } from './fixtures-commit';
import { project } from './fixtures-project';
import { anchorIdOf, histAt, reopen } from './fixtures-records';
import { featuresAt, verticesAt } from './live-lookup';
import { buildChangeStartIntent, type AnchorIntervalEditIntent } from './property/index';
import { UI_COMMAND_LABEL } from './shell/command-result';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

/** 0 年から最上位の面 `ids`（一辺 10 の四角を横に並べ、隣と共有頂点でつなぐ）。`ends` は終わりの年。 */
export function tiles(ids: readonly string[], ends: Readonly<Record<string, number>> = {}): DomainRoot {
  const made: { feature: Feature; vertices: Vertex[] }[] = [];
  const histories: FeatureHistory[] = [];
  ids.forEach((id, i) => {
    const t = leafTile(id, i * 10, 0, 10, 10, undefined, made);
    made.push(t);
    histories.push(histAt(id, 0, [t.feature], t.vertices, ends[id] ?? null));
  });
  return project(histories);
}

/** `year` 年に、地物 `target` を `to`（地物の id か決め方）の下へ所属変更する。 */
export function reparent(root: DomainRoot, target: string, to: string | ParentDecision, year: number): DomainRoot {
  const t = Y(year);
  const decision = typeof to === 'string' ? parentExisting(fid(to)) : to;
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), [fid(target)], decision, {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  // 年を変えて所属変更を重ねても、新しい番号がぶつからないようにする。
  const moved = createLiveAffiliationBinding(accessOf(root, `r${String(year)}`)).startProcess(
    toAffiliationEditProposal(built.proposal, t),
  );
  if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${JSON.stringify(moved)}`);
  return moved.state;
}

/** 画面で描いた多角形を、`year` 年に `parent` の下へ追加する。`snap` が頂点を返した角は、その頂点を使う。 */
export function addPoly(
  root: DomainRoot,
  id: string,
  corners: readonly (readonly [number, number])[],
  year: number,
  parent: string,
  snap: (lon: number, lat: number) => Vertex | undefined = () => undefined,
): DomainRoot {
  const vertices = corners.map(
    ([lon, lat], i) => snap(lon, lat) ?? createVertex(asVertexId(`${id}-v${String(i)}`), { lon, lat }),
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
    { parentId: fid(parent) },
  );
  const result = createLiveAddBinding(accessOf(root)).startProcess(
    createEditProposal(feature.id, Y(year), { feature, vertices, sharedCandidateIds: new Map<never, never>() }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`追加が確定しなかった: ${result.status}`);
  return result.state;
}

export const square = (west: number, south: number, size: number): [number, number][] => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size],
];

/** `year` 年に、地物 `id` の頂点 `vertexId` を `to` へ動かす。 */
export function moveVertex(
  root: DomainRoot,
  id: FeatureId,
  vertexId: string,
  to: { lon: number; lat: number },
  year: number,
): DomainRoot {
  const at = Y(year);
  const target = featuresAt(root, at).find((f) => f.id === id);
  if (target === undefined) throw new Error(`${String(year)} 年に ${String(id)} が居ない`);
  const result = createLiveShapeEditBinding(accessOf(root), UI_COMMAND_LABEL.Edit).startProcess(
    createEditProposal(id, at, { feature: target, vertices: [createVertex(asVertexId(vertexId), to)] }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`形の編集が確定しなかった: ${result.status}`);
  return result.state;
}

export const startInterval = (root: DomainRoot, intent: AnchorIntervalEditIntent) =>
  createLiveIntervalBinding(accessOf(root)).start(intent);

/** 存続期間の編集を確定する。取り消すと元の記録に戻り、押す前の空打ちが確定と同じ記録を返すことも確かめる。 */
export function commitInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const started = startInterval(root, intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${JSON.stringify(started.reason)}`);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${started.result.status}`);
  expect(projectsEqual(started.result.command.undo(started.result.state).state, root)).toBe(true);
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok && projectsEqual(preview.finalState, started.result.state)).toBe(true);
  return started.result.state;
}

/** 確定の束ねを通さず、組み立てだけで確定した形。 */
export function builtInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const built = previewAnchorIntervalForRoot(root, intent);
  if (!built.ok) throw new Error(`組み立てが断った: ${built.reason.code}`);
  return built.finalState;
}

/** 地物 `id` の `year` 年に始まる歴史の錨の開始年を `to` にする。 */
export const startAt = (root: DomainRoot, id: string, year: number, to: number): DomainRoot =>
  commitInterval(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, year), Y(to)));

/** 読み込みの検査・年をまたぐ検査・保存前の確認・開き直した後の検査による指摘一覧（すべて空のはず）。 */
export function complaints(root: DomainRoot): unknown[] {
  const again = reopen(root);
  return [
    ...checkConsistency(root, calendar).inconsistencies.map((i) => ['load', i.detail ?? i.kind, i.featureIds.map(String), i.atTime?.year]),
    ...checkHierarchyOverTime(root.histories, calendar).map((i) => ['over-time', i.detail ?? i.kind, i.featureIds.map(String)]),
    ...checkBeforeSave(root, calendar).map((p) => ['pre-save', p.kind, String(p.featureId), p.atTime?.year]),
    ...checkConsistency(again, calendar).inconsistencies.map((i) => ['reopen', i.detail ?? i.kind, i.featureIds.map(String)]),
  ];
}

/** `year` 年の画面（存在する地物の断面）での `id` の種類・下位領域・直轄領。 */
export function lookAt(
  root: DomainRoot,
  id: string,
  year: number,
): { kind: string | undefined; directDomains: string[]; children: string[] } {
  const features = featuresAt(root, Y(year));
  const self = features.find((f) => f.id === fid(id));
  return {
    kind: self?.kind,
    directDomains: features.filter((f) => f.parentId === fid(id) && isDirectDomainLeaf(f)).map((f) => String(f.id)),
    children: features
      .filter((f) => f.parentId === fid(id) && !isDirectDomainLeaf(f))
      .map((f) => String(f.id))
      .sort(),
  };
}

/** `year` 年に `id` を所属に書いている地物（並べ替え済み）。 */
export const actualAt = (root: DomainRoot, id: string, year: number): string[] =>
  featuresAt(root, Y(year))
    .filter((f) => f.parentId === fid(id))
    .map((f) => String(f.id))
    .sort();

export function directDomainOf(root: DomainRoot, parent: string, year: number): FeatureId {
  const found = featuresAt(root, Y(year)).find((f) => f.parentId === fid(parent) && isDirectDomainLeaf(f));
  if (found === undefined) throw new Error(`${String(year)} 年に ${parent} の直轄領が居ない`);
  return found.id;
}

/** `year` 年の画面の、末端地物 `id` の面積（度²）。 */
export function areaAt(root: DomainRoot, id: string, year: number): number {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(id));
  if (f?.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(year)} 年の ${id} が 1 枚の面でない`);
  const land = resolveLeafShape(f.shape, verticesAt(root, Y(year)));
  if (land === undefined) throw new Error('形が解けない');
  return netLonLatArea(land);
}
