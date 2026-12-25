// 形を無くして地物がその年から居なくなる操作（頂点の削除・最後の外周の削除）と、存続期間の編集を、画面と
// 同じ束ね（`createVertexDeleteBinding`・`createLiveShapeEditBinding`・`createLiveIntervalBinding`）で続けて
// 当てる試験の部品。確定は結果の取り消し単位（`command`）ごと積むので、取り消し・やり直しも画面と同じ道を通る。
// 単体（`vanish-shape-*.test.ts`）だけが使う。

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import type { Command } from '../domain/command/command';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import {
  FEATURE_KIND,
  createAggregateFeature,
  createLeafFeature,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { existenceIndexOf, existenceIntervals, existingSliceAt } from '../domain/hierarchy/existence';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type AnchorId, type FeatureId } from '../domain/ids';
import { checkConsistency, type Inconsistency } from '../domain/persistence/consistency';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkBeforeSave, isBlockingPreSaveProblem } from '../domain/persistence/pre-save';
import { manifestToProject, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { snapshotForDeletedFeature } from '../domain/ring-edit/confirm';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

import { createLiveShapeEditBinding, createVertexDeleteBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from './property/contracts';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { buildVertexDeletePlan } from './vertex-delete';

export const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
export const Y = (year: number): TimePoint => timePointYear(year);
export const F = asFeatureId;

/** ids と座標の組から頂点を作る。 */
export const verts = (pairs: ReadonlyArray<readonly [string, number, number]>): Vertex[] =>
  pairs.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

/** 外周 1 本の末端地物。 */
export function leafOf(
  id: string,
  ring: readonly string[],
  opts: { readonly parent?: string; readonly directDomain?: boolean } = {},
): LeafFeature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map(asVertexId))]),
    {
      ...(opts.parent === undefined ? {} : { parentId: asFeatureId(opts.parent) }),
      ...(opts.directDomain === true ? { directDomain: true } : {}),
    },
  );
}

export const aggOf = (id: string, children: readonly string[], parent?: string): Feature =>
  createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    COLOR,
    children.map(asFeatureId),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );

export interface EntrySpec {
  readonly year: number;
  readonly end?: number;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}

export function hist(owner: string, entries: readonly EntrySpec[]): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: e.features,
            vertices: createVertexStore(e.vertices),
          }),
          timePointYear(e.year),
          e.end === undefined ? null : timePointYear(e.end),
        ),
      ),
    },
  };
}

export function project(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  } as DomainRoot;
}

/** 読み込みの検査の結果を「種類/詳細[地物]@年」の文字列で。 */
export const issues = (root: DomainRoot): string[] =>
  checkConsistency(root, calendar).inconsistencies.map(issueText);

function issueText(i: Inconsistency): string {
  return `${i.kind}${i.detail ? `/${i.detail}` : ''}[${i.featureIds.join(',')}]@${i.atTime ? String(i.atTime.year) : ''}`;
}

/** 保存の前の検査の結果を「種類(止める|聞く)」の文字列で。 */
export const preSave = (root: DomainRoot): string[] =>
  checkBeforeSave(root, calendar).map(
    (p) => `${p.kind}(${isBlockingPreSaveProblem(p) ? '止める' : '聞く'})`,
  );

/** 保存 → 開き直し（JSON を通す）。 */
export function reopen(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  return manifestToProject(parsed.manifest) as DomainRoot;
}

/** その地物の自分の系列の錨の開始年（終わりがあれば「開始-終わり」）。系列が無ければ null。 */
export function starts(root: DomainRoot, owner: string): string[] | null {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner));
  if (h === undefined) return null;
  return h.series.entries.map((e) => `${String(e.start.year)}${e.end ? `-${String(e.end.year)}` : ''}`);
}

/** その年に存在する地物の id（並べ替え済み）。 */
export const existing = (root: DomainRoot, year: number): string[] =>
  existingSliceAt(root.histories, Y(year), calendar).features.map((f) => String(f.id)).sort();

/** その年の上位領域 `aggId` の記録に書かれた下位領域の一覧（集約地物の記録が無ければ null）。 */
export function childIdsAt(root: DomainRoot, aggId: string, year: number): string[] | null {
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(aggId));
    if (f !== undefined) return f.kind === FEATURE_KIND.Aggregate ? f.childIds.map(String) : null;
  }
  return null;
}

/** その地物が存在する区間（「開始-終わり」。終わりが無ければ開始だけ）。 */
export const existsIn = (root: DomainRoot, id: string): string[] =>
  existenceIntervals(existenceIndexOf(root.histories, calendar), asFeatureId(id)).map(
    (iv) => `${String(iv.start.year)}${iv.end ? `-${String(iv.end.year)}` : ''}`,
  );

/**
 * その年に存在する上位領域 `aggId` の、存在する下位領域（一覧に書かれた順）。上位領域がその年に存在しなければ null。
 * 記録に書かれた一覧は {@link childIdsAt}。
 */
export function standingChildIdsAt(root: DomainRoot, aggId: string, year: number): string[] | null {
  const features = existingSliceAt(root.histories, Y(year), calendar).features;
  const agg = features.find((f) => f.id === asFeatureId(aggId));
  if (agg === undefined || agg.kind !== FEATURE_KIND.Aggregate) return null;
  const under = new Set(features.filter((f) => f.parentId === agg.id).map((f) => f.id));
  return agg.childIds.filter((id) => under.has(id)).map(String);
}

/** 画面の真似: 根を 1 つ持ち、確定で取り消し単位を積む。 */
export class VanishApp {
  root: DomainRoot;
  private readonly done: { readonly command: Command<DomainRoot> }[] = [];
  private readonly undone: { readonly command: Command<DomainRoot> }[] = [];
  private readonly access = { getRoot: (): DomainRoot => this.root };
  private readonly vdel = createVertexDeleteBinding(this.access);
  private readonly ringEdit = createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.RingDelete);
  private readonly interval = createLiveIntervalBinding(this.access);

  constructor(root: DomainRoot) {
    this.root = root;
  }

  private settle(result: ProcessResult<DomainRoot>): string {
    if (result.status !== PROCESS_STATUS.Committed) {
      return `${result.status}: ${(result as { message?: string }).message ?? ''}`;
    }
    this.done.push({ command: result.command });
    this.undone.length = 0;
    this.root = result.state;
    return 'committed';
  }

  /** 最後に確定した命令が、触ったと言う地物。 */
  lastTouched(): ReadonlySet<unknown> {
    const top = this.done[this.done.length - 1];
    if (top === undefined) throw new Error('確定したものが無い');
    return top.command.execute(this.root).result.touched;
  }

  undo(): void {
    const top = this.done.pop();
    if (top === undefined) throw new Error('取り消すものが無い');
    this.root = top.command.undo(this.root).state;
    this.undone.push(top);
  }

  redo(): void {
    const top = this.undone.pop();
    if (top === undefined) throw new Error('やり直すものが無い');
    this.root = top.command.redo(this.root).state;
    this.done.push(top);
  }

  /** 頂点の削除（画面と同じ計画）。`plan` は計画の種類（地物ごと消えるなら delete-feature）。 */
  deleteVertices(id: string, year: number, ids: readonly string[]): { status: string; plan: string } {
    const T = Y(year);
    const plan = buildVertexDeletePlan(
      { getRoot: () => this.root, getTime: () => T },
      { ownerFeatureId: asFeatureId(id), vertexIds: new Set(ids.map(asVertexId)) },
    );
    if (plan === null) return { status: 'noop', plan: 'none' };
    if (plan.kind === 'refused') return { status: `refused: ${plan.message}`, plan: plan.kind };
    const p = createEditProposal(plan.featureId, T, plan.snapshot);
    return { status: this.settle(this.vdel.startProcess(p)), plan: plan.kind };
  }

  /** 穴・飛び地の道具で、地物の最後の外周を消す（地物がその年から居なくなる）。 */
  deleteLastOuter(id: string, year: number): string {
    const p = createEditProposal(asFeatureId(id), Y(year), snapshotForDeletedFeature(asFeatureId(id)));
    return this.settle(this.ringEdit.startProcess(p));
  }

  private intervalOp(intent: AnchorIntervalEditIntent): string {
    const s = this.interval.start(intent);
    if (!s.ok) return `refused: ${JSON.stringify(s.reason)}`;
    return this.settle(s.result);
  }

  anchorIdAt(owner: string, year: number): AnchorId {
    const h = this.root.histories.find((x) => x.featureId === asFeatureId(owner));
    const e = h?.series.entries.find((x) => x.start.year === year);
    if (e === undefined) throw new Error(`${owner} に ${String(year)} 年の錨が無い`);
    return e.anchor.id;
  }

  deleteAnchor(owner: string, year: number): string {
    return this.intervalOp({
      featureId: asFeatureId(owner),
      anchorId: this.anchorIdAt(owner, year),
      op: ANCHOR_INTERVAL_OP.Delete,
    });
  }

  changeStart(owner: string, fromYear: number, toYear: number): string {
    return this.intervalOp({
      featureId: asFeatureId(owner),
      anchorId: this.anchorIdAt(owner, fromYear),
      op: ANCHOR_INTERVAL_OP.ChangeStart,
      newStart: Y(toYear),
    });
  }

  /** 存続期間の操作の空打ち（押す前の板が使うのと同じ）。 */
  intervalIntent(owner: string, year: number): AnchorIntervalEditIntent {
    return {
      featureId: asFeatureId(owner),
      anchorId: this.anchorIdAt(owner, year),
      op: ANCHOR_INTERVAL_OP.Delete,
    };
  }
}

export type { FeatureId };
