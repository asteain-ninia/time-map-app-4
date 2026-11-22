// 性質テスト: 前の年に吸着した線 N を **先に** 足した記録と **最後に** 足した記録が同じになる（所有者の裁定
// 2026-11-08・2026-11-22 の案 A。技術方針 §6.13）。固定の形を 1 つずつ足しても、順番で結果が変わる別の形が
// 残り続けたので、確定の年をばらした列を無作為に作って比べる。
//
// 形: 線 L0〜L3（どれも 0 年から、頂点 2 つ）。確定の列は 2000・3000・4000 年のどれかに掛ける次の 3 種。
//   - 吸着: ある線のその年の頂点を、別の線がその年に引く頂点へ吸着する（吸着で入った頂点をさらに吸着し直す形も出る）。
//   - 存続期間の短縮: ある線をその年で終わらせる。
//   - 錨の削除: ある線のその年に始まる錨を消す（その年からの姿が 1 つ前の姿に戻る）。
// N の足し方は 2 通り。
//   - 追加: 1000 年に、線の頂点 2 つへ吸着した線 N を足す。
//   - 吸着: 0 年から居る線 N の自分の頂点 x を、1000 年に線の頂点へ吸着する。N は前もって、後の年に x を別の
//     頂点へ吸着した錨を持つことがある（後の錨を持つ地物の後追い）。
// 確定の列は N の居ない（N が吸着する前の）記録で組み立て、同じ列を N を先に足した記録にも掛ける。
//
// 生成から外す形（どれも `fc.pre`。理由は各所の注釈）:
//   - 先に足した側で吸着の確定そのものが断られる形（N が掴んだ頂点と吸着先を両方引く。FR-32）。
//   - 吸着の持ち込みが後ろの錨の潰れで止まる形（後ろの錨の同じ線が、掴んだ頂点と吸着先を両方引く。確定の側の不具合）。
//
// この生成では出ない形: 線はどれも 0 年から居るので、吸着先の頂点は必ずどれかの記録が前に引いている。吸着先の
// 持ち主を全部の年から消して、吸着先の座標が記録のどこにも残らない形（書き置きは頂点の id だけを持つ）は作らない。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { editFeatureInterval, endRunAt } from '../affiliation/interval-edit';
import { deleteAnchor, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createLineFeature, referencedVertexIds, type Feature } from '../feature';
import { asFeatureId, asVertexId, type VertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/index';
import { timePointYear } from '../time/time-point';
import { createVertex, getVertex, type Vertex } from '../vertex';
import { applyAddProposal, applyEditProposal } from './apply-proposal';
import type { FeatureSnapshot } from './edit-flow';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const YEARS = [2000, 3000, 4000] as const;
const OWNERS = ['L0', 'L1', 'L2', 'L3'] as const;
const N_YEAR = 1000;

interface Piece {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
type Corner = readonly [id: string, lon: number, lat: number];
const line = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLineFeature(asFeatureId(name), createBasicAttributes(name, 0, 9999), COLOR, list.map(([id]) => asVertexId(id))),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
/** 線 Li の頂点（p は下、q は上）。どの頂点も別の座標。 */
const ownerCorners = (i: number): readonly Corner[] => [
  [`p${String(i)}`, 10 * i, 0],
  [`q${String(i)}`, 10 * i + 3, 20],
];
const BASE_IDS: readonly Corner[] = OWNERS.flatMap((_, i) => ownerCorners(i));

function add(root: DomainProject, year: number, piece: Piece): DomainProject {
  return applyAddProposal(
    root,
    createEditProposal(piece.feature.id, timePointYear(year), { feature: piece.feature, vertices: piece.vertices, sharedCandidateIds: new Map() }),
    CAL,
  );
}
const baseProject = (): DomainProject =>
  OWNERS.reduce<DomainProject>((root, name, i) => add(root, 0, line(name, ownerCorners(i))), {
    histories: [],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
  });

/** その年のその地物（居なければ undefined）と、その年の頂点表。 */
function featureAt(root: DomainProject, owner: string, year: number) {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner));
  if (h === undefined) return undefined;
  const r = resolveAt(h.series, timePointYear(year), CAL);
  if (r.kind !== 'present') return undefined;
  const feature = r.entry.anchor.snapshot.features.find((f) => f.id === asFeatureId(owner));
  return feature === undefined ? undefined : { feature, vertices: r.entry.anchor.snapshot.vertices, entry: r.entry };
}

/** 確定 1 つ（頂点の id まで決めたもの）。同じものを、N を先に足した記録にも掛ける。 */
type Step =
  | { readonly kind: 'snap'; readonly owner: string; readonly year: number; readonly dragged: VertexId; readonly target: VertexId }
  | { readonly kind: 'end'; readonly owner: string; readonly year: number }
  | { readonly kind: 'drop'; readonly owner: string; readonly year: number };

/** 確定を掛ける。掛けられない（その年に居ない・掴む頂点を引いていない・断られる）なら undefined。投げるのは吸着の潰れだけ。 */
function applyStep(root: DomainProject, step: Step): DomainProject | undefined {
  const fid = asFeatureId(step.owner);
  const at = featureAt(root, step.owner, step.year);
  if (step.kind === 'snap') {
    if (at === undefined || !referencedVertexIds(at.feature).includes(step.dragged)) return undefined;
    const body = getVertex(at.vertices, step.dragged);
    if (body === undefined) return undefined;
    const snapshot: FeatureSnapshot = {
      feature: at.feature,
      // 離した場所は吸着先そのものではない（確定が吸着先の座標へ置き直す）。
      vertices: [createVertex(step.dragged, { lon: body.coordinate.lon + 0.25, lat: body.coordinate.lat + 0.25 })],
      sharePair: { dragged: step.dragged, target: step.target },
    };
    return applyEditProposal(root, createEditProposal(fid, timePointYear(step.year), snapshot), CAL);
  }
  if (step.kind === 'end') {
    if (at === undefined) return undefined;
    const edited = editFeatureInterval(root.histories, fid, (s) => endRunAt(s, fid, at.entry.anchor.id, timePointYear(step.year), CAL), CAL);
    return edited.ok ? { ...root, histories: edited.histories } : undefined;
  }
  const entry = root.histories.find((h) => h.featureId === fid)?.series.entries.find((e) => e.start.year === step.year);
  if (entry === undefined) return undefined;
  const edited = editFeatureInterval(root.histories, fid, (s) => deleteAnchor(s, entry.anchor.id, CAL), CAL);
  return edited.ok ? { ...root, histories: edited.histories } : undefined;
}

/** 生成器が出す確定の下書き（頂点は「線の何番目」で指す。記録に当てて {@link Step} にする）。 */
type Draft =
  | { readonly kind: 'snap'; readonly owner: number; readonly year: number; readonly slot: number; readonly targetOwner: number; readonly targetSlot: number }
  | { readonly kind: 'end'; readonly owner: number; readonly year: number }
  | { readonly kind: 'drop'; readonly owner: number; readonly year: number };

const yearArb = fc.constantFrom(...YEARS);
const ownerArb = fc.integer({ min: 0, max: OWNERS.length - 1 });
const slotArb = fc.integer({ min: 0, max: 1 });
const draftArb: fc.Arbitrary<Draft> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ kind: fc.constant('snap' as const), owner: ownerArb, year: yearArb, slot: slotArb, targetOwner: ownerArb, targetSlot: slotArb }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('end' as const), owner: ownerArb, year: yearArb }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('drop' as const), owner: ownerArb, year: yearArb }) },
);

/** 下書きをいまの記録に当てて確定にする（当たらなければ undefined）。 */
function resolveDraft(root: DomainProject, draft: Draft): Step | undefined {
  const owner = OWNERS[draft.owner]!;
  if (draft.kind !== 'snap') return { kind: draft.kind, owner, year: draft.year };
  if (draft.owner === draft.targetOwner) return undefined;
  const own = featureAt(root, owner, draft.year);
  const other = featureAt(root, OWNERS[draft.targetOwner]!, draft.year);
  if (own === undefined || other === undefined) return undefined;
  const dragged = referencedVertexIds(own.feature)[draft.slot];
  const target = referencedVertexIds(other.feature)[draft.targetSlot];
  if (dragged === undefined || target === undefined || dragged === target) return undefined;
  return { kind: 'snap', owner, year: draft.year, dragged, target };
}

const isCollapse = (error: unknown): boolean => error instanceof Error && /collapses a ring/.test(error.message);

/** 下書きの列を、N の居ない記録に順に掛けて、掛かった確定の列と結果を返す（潰れて断られる吸着は飛ばす）。 */
function runDrafts(root: DomainProject, drafts: readonly Draft[]): { readonly steps: readonly Step[]; readonly state: DomainProject } {
  const steps: Step[] = [];
  let state = root;
  for (const draft of drafts) {
    const step = resolveDraft(state, draft);
    if (step === undefined) continue;
    let next: DomainProject | undefined;
    try {
      next = applyStep(state, step);
    } catch (error) {
      if (isCollapse(error)) continue;
      throw error;
    }
    if (next === undefined) continue;
    steps.push(step);
    state = next;
  }
  return { steps, state };
}

/**
 * 同じ確定の列を、N を先に足した記録に掛ける。比べられない形になったら undefined:
 * - 吸着の確定が潰れで断られた（N が掴んだ頂点と吸着先を両方引く形。N を最後に足した側には断られる確定が無いので、
 *   比べる相手が無い。`docs/現状.md` の (1a)）。
 * - どれかの確定の前後に、吸着の持ち込みが後ろの錨の潰れで止まる形になった（{@link carryStoppedByCollapse}。
 *   後の確定がその形を消すことがあるので、確定ごとに見る）。
 */
function replaySteps(root: DomainProject, steps: readonly Step[]): DomainProject | undefined {
  let state = root;
  for (const step of steps) {
    if (carryStoppedByCollapse(state, step)) return undefined;
    try {
      const next = applyStep(state, step);
      if (next === undefined) throw new Error(`先に足した側で確定が掛からない: ${JSON.stringify(step)}`);
      state = next;
    } catch (error) {
      if (isCollapse(error)) return undefined;
      throw error;
    }
    if (carryStoppedByCollapse(state)) return undefined;
  }
  return state;
}

/** 記録の形（履歴ごとの錨の開始・終わり・id、地物が引く id の並び、頂点の体）。比べるための写し。 */
function recordOf(root: DomainProject) {
  return [...root.histories]
    .sort((a, b) => String(a.featureId).localeCompare(String(b.featureId)))
    .map((h) => ({
      feature: String(h.featureId),
      entries: h.series.entries.map((e) => ({
        start: e.start.year,
        end: e.end?.year ?? null,
        anchor: String(e.anchor.id),
        features: e.anchor.snapshot.features.map((f) => [String(f.id), ...referencedVertexIds(f).map(String)]),
        vertices: [...e.anchor.snapshot.vertices.byId.values()]
          .map((b) => `${String(b.id)}@${String(b.coordinate.lon)},${String(b.coordinate.lat)}`)
          .sort(),
      })),
    }));
}

/**
 * どれかの吸着（書き置き）について、その年より後ろの錨で、同じ線が掴んだ頂点と吸着先を両方引いているか。
 *
 * 吸着の確定は、付け替えを後ろの錨へ持ち込むとき、その錨の同じ並びが吸着先も引いていると id の付け替えを止める
 * （FR-32）。ところが掴んだ頂点の座標は先に吸着先へ動かしてあるので、止まった錨には同じ座標の別の頂点が 2 つ並ぶ
 * （長さ 0 の辺。後の確定が片方を付け替えると、頂点が違う座標に残る）。後追いではなく確定の側の不具合である。
 * この座標の動きは「吸着より前に済んでいた移動」と記録の上で見分けが付かないので、最後に足した N はその年に
 * 錨を 1 本多く持つか、その頂点を違う座標で持つ。
 */
function carryStoppedByCollapse(root: DomainProject, pending?: Step): boolean {
  const pairs = (root.snapMarks ?? []).map((m) => ({ year: m.at.year, from: m.from, to: m.to }));
  // これから掛ける吸着も見る（止まった錨を、同じ確定の後追いが書き換えて形が残らないことがある）。
  if (pending?.kind === 'snap') pairs.push({ year: pending.year, from: pending.dragged, to: pending.target });
  return pairs.some((pair) =>
    root.histories.some((h) =>
      h.series.entries.some(
        (e) =>
          e.start.year > pair.year &&
          e.anchor.snapshot.features.some((f) => {
            const ids = referencedVertexIds(f);
            return ids.includes(pair.from) && ids.includes(pair.to);
          }),
      ),
    ),
  );
}

function expectSameRecord(first: DomainProject, last: DomainProject): void {
  // 読み込みの検査が何も言わないことは、両方の順で確かめる（食い違った記録どうしが一致しても通さない）。
  expect(checkConsistency(last, CAL).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  expect(checkConsistency(first, CAL).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  expect(recordOf(last)).toEqual(recordOf(first));
}

const draftsArb = fc.array(draftArb, { minLength: 1, maxLength: 7 });

describe('前の年に吸着した線を、先に足しても最後に足しても同じ記録になる（確定の年をばらした列。B213）', () => {
  it('追加の道具: 1000 年に線の頂点 2 つへ吸着した線 N を足す', () => {
    fc.assert(
      fc.property(
        draftsArb,
        fc.integer({ min: 0, max: BASE_IDS.length - 1 }),
        fc.integer({ min: 1, max: BASE_IDS.length - 1 }),
        (drafts, a, offset) => {
          const cornerA = BASE_IDS[a]!;
          const cornerB = BASE_IDS[(a + offset) % BASE_IDS.length]!;
          const N = line('N', [cornerA, cornerB, ['n1', -50, -50]]);
          const base = baseProject();
          const { steps, state } = runDrafts(base, drafts);
          fc.pre(steps.length > 0);
          const last = add(state, N_YEAR, N);
          const first = replaySteps(add(base, N_YEAR, N), steps);
          fc.pre(first !== undefined);
          expectSameRecord(first!, last);
        },
      ),
      { numRuns: 600 },
    );
  });

  it('「頂点」の道具: 0 年から居る線 N の頂点 x を、1000 年に線の頂点へ吸着する（N は後の年に x を吸着し直した錨を持つことがある）', () => {
    fc.assert(
      fc.property(
        draftsArb,
        fc.integer({ min: 0, max: BASE_IDS.length - 1 }),
        fc.array(fc.record({ year: yearArb, target: fc.integer({ min: 0, max: BASE_IDS.length - 1 }) }), { maxLength: 2 }),
        (drafts, t, ownLater) => {
          const N = line('N', [['x', -50, -50], ['n1', -60, -60]]);
          let base = add(baseProject(), 0, N);
          // N が前もって後の年に持つ、自分の吸着（どちらの順でも先に済んでいる）。
          for (const own of ownLater) {
            base = applyStep(base, { kind: 'snap', owner: 'N', year: own.year, dragged: asVertexId('x'), target: asVertexId(BASE_IDS[own.target]![0]) }) ?? base;
          }
          const nStep: Step = { kind: 'snap', owner: 'N', year: N_YEAR, dragged: asVertexId('x'), target: asVertexId(BASE_IDS[t]![0]) };
          const { steps, state } = runDrafts(base, drafts);
          fc.pre(steps.length > 0);
          const last = applyStep(state, nStep);
          const early = applyStep(base, nStep);
          if (last === undefined || early === undefined) throw new Error('N の吸着が掛からない');
          const first = replaySteps(early, steps);
          fc.pre(first !== undefined);
          expectSameRecord(first!, last);
        },
      ),
      { numRuns: 600 },
    );
  });
});
