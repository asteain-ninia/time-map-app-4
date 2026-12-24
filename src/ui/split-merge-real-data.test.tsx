// 実データで「分ける・結ぶで増える錨は、形（座標の並び）か顔ぶれの変わる地物の分だけ」を固定する
// （B136。バグ狩り 2026-11-01 の 1-2 の再現そのもの）。
//
// 3000 年にアルラーク国を水平線で分け、3200 年にエテ合議国とテレン合議国を結ぶ（どちらも道具の
// 組み立て → 確定と同じ道）。直す前は、分けると 3000 年の錨が 23 本増え、うち 17 本は座標の並びが
// 同じで頂点の id だけ違う隣の地物（島 47 など）だった。結ぶと 14 本増え、うち 11 本が同じ種類の
// 隣（集約地物のデーレ共和国の履歴にも立った）。
//
// 実データは `derle-import/`（または `DERLE_TMAP_DIR`）にあるときだけ読む。**読むだけ**で
// 保存はしない（正準のファイルを書き換える経路を通らない）。無ければ飛ばす。

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../domain/anchor-series';
import { createBasicAttributes } from '../domain/attributes';
import { applySplitProposal } from '../domain/editing/apply-carve-proposal';
import { applyMergeProposal } from '../domain/editing/apply-merge-proposal';
import { referencedVertexIds, type Feature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
  toEditProposal,
} from '../domain/knife/proposal';
import { executeSplit, largestPieceIndex } from '../domain/knife/split-geometry';
import { parentNone, propertyInherit } from '../domain/merge/decision';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../domain/merge/proposal';
import { isParsed, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import {
  manifestToProject,
  projectsEqual,
  serialize,
  type DomainProject,
} from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../domain/vertex';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../domain/vertex-reuse';
import { autoRepairOnLoad } from '../domain/persistence/repair';
import { loadTmapBytes } from '../shell/io/load';
import { createGeoParams } from '../domain/geo/geo-params';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'derle-import');
const realPath = join(dataDir, REAL_DATA_FILE);
const calendar = getCalendar('gregorian');

/** アプリの「開く」と同じく、下位領域の記録を下位領域ごとの歴史の錨へ揃えてから使う（B58）。 */
function load(): DomainProject {
  const res = loadTmapBytes(realPath, new Uint8Array(readFileSync(realPath)));
  if (!res.ok) throw new Error(`load failed: ${res.reason}`);
  return autoRepairOnLoad(manifestToProject(res.manifest), calendar).project;
}

let counter = 0;
const ids = {
  nextFeatureId: () => asFeatureId(`t-f-${String(counter++)}`),
  nextVertexId: () => asVertexId(`t-v-${String(counter++)}`),
  nextRingId: () => asRingId(`t-r-${String(counter++)}`),
};

function at(p: DomainProject, year: number): { features: Feature[]; store: VertexStore } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of p.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, store: createVertexStore(vertices) };
}

function coordsOf(f: Feature, store: VertexStore): string {
  return referencedVertexIds(f)
    .map((id) => {
      const body = getVertex(store, id);
      return body === undefined ? `?${String(id)}` : `${String(body.coordinate.lon)},${String(body.coordinate.lat)}`;
    })
    .join(';');
}

/**
 * `year` 年に始まる錨が増えた履歴を、その直前の状態と比べて分類する。
 * 「形か顔ぶれ」= 座標の並びが変わった地物か、新しく居る／居なくなった地物を含む。
 * 「id だけ」= 座標の並びが同じで頂点の id だけ違う（B136 の症状）。
 */
function classifyNewAnchors(before: DomainProject, after: DomainProject, year: number) {
  const shapeOrMembers: string[] = [];
  const idsOnly: string[] = [];
  const nothing: string[] = [];
  for (const h of after.histories) {
    const entry = h.series.entries.find((e) => e.start.year === year);
    if (entry === undefined) continue;
    const hb = before.histories.find((x) => x.featureId === h.featureId);
    if (hb?.series.entries.some((e) => e.start.year === year) === true) continue; // 前からある錨
    const prev = hb === undefined ? undefined : resolveAt(hb.series, timePointYear(year), calendar);
    const prevSnap = prev?.kind === 'present' ? prev.entry.anchor.snapshot : undefined;
    const snap = entry.anchor.snapshot;
    const name =
      snap.features.find((f) => f.id === h.featureId)?.attributes.name ??
      prevSnap?.features.find((f) => f.id === h.featureId)?.attributes.name ??
      String(h.featureId);
    let coords = false;
    let idOnly = false;
    for (const f of snap.features) {
      const pf = prevSnap?.features.find((g) => g.id === f.id);
      if (pf === undefined) {
        coords = true;
        continue;
      }
      if (coordsOf(pf, prevSnap!.vertices) !== coordsOf(f, snap.vertices)) coords = true;
      else if (referencedVertexIds(pf).join(';') !== referencedVertexIds(f).join(';')) idOnly = true;
    }
    if (prevSnap?.features.some((pf) => !snap.features.some((f) => f.id === pf.id)) === true) coords = true;
    if (coords) shapeOrMembers.push(name);
    else if (idOnly) idsOnly.push(name);
    else nothing.push(name);
  }
  return { shapeOrMembers, idsOnly, nothing };
}

function anchorCount(p: DomainProject): number {
  return p.histories.reduce((n, h) => n + h.series.entries.length, 0);
}

describe.skipIf(!existsSync(realPath))('実データ — 分ける・結ぶで増える錨は、形か顔ぶれの変わる地物の分だけ（B136）', () => {
  it('3000 年にアルラーク国を水平線で分け、3200 年にエテ合議国とテレン合議国を結ぶ', () => {
    const root = load();

    // --- 分ける（3000 年、外接矩形の中央を通る水平線。バグ狩りの手順と同じ 5 片になる）---
    const w3000 = at(root, 3000);
    const alruk = w3000.features.find((f) => f.kind === 'leaf' && f.attributes.name === 'アルラーク国');
    if (alruk?.kind !== 'leaf') throw new Error('アルラーク国が居ない');
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const id of referencedVertexIds(alruk)) {
      const body = getVertex(w3000.store, id)!;
      minLon = Math.min(minLon, body.coordinate.lon);
      maxLon = Math.max(maxLon, body.coordinate.lon);
      minLat = Math.min(minLat, body.coordinate.lat);
      maxLat = Math.max(maxLat, body.coordinate.lat);
    }
    const midLat = (minLat + maxLat) / 2;
    const result = executeSplit(
      alruk,
      w3000.store,
      createOpenKnifeLine([
        { lon: minLon - 1, lat: midLat },
        { lon: maxLon + 1, lat: midLat },
      ]),
    );
    if (result === undefined) throw new Error('分けられない');
    const splitProposal = assembleSplitProposal({
      target: alruk,
      store: w3000.store.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
      nonInherited: { attributes: createBasicAttributes('アルラーク分領', 3000, 3000), color: alruk.color },
      ids,
      // App の配線と同じ判定（後の錨で動く頂点は使い回さない。実データには 3000 年より後ろの錨が無い）。
      reusable: createVertexReuseCheck(root.histories, timePointYear(3000), calendar),
    });
    // 座標の変わらない頂点は元の id のまま（付け替えが無い）。
    expect(splitProposal.vertexRemap.size).toBe(0);
    const afterSplit = applySplitProposal(root, toEditProposal(splitProposal, timePointYear(3000)), calendar);
    const split = classifyNewAnchors(root, afterSplit, 3000);
    // 直す前: idsOnly に隣の 17 地物（アルラーク付近の領域 03/10〜15、アレクリオ大山脈付近の領域
    // 01〜05/18、アゥサンザイーン山麓付近の領域26、？？？湾の島 41/42/47）が並んだ。
    expect(split.idsOnly).toEqual([]);
    expect(split.nothing).toEqual([]);
    // 増えるのは、アルラーク国・新しい片 4 つの 5 本。切り口が共有辺の途中に入る隣（領域06）は、錨を増やさずに
    // 前からの錨へ切り口が入る（形は変わらない。B368）。
    expect(anchorCount(afterSplit) - anchorCount(root)).toBe(split.shapeOrMembers.length);
    expect(split.shapeOrMembers.length).toBe(5);
    expect(split.shapeOrMembers).toContain('アルラーク国');

    // --- 結ぶ（3200 年、エテ合議国＋テレン合議国。どちらも最上位で、素性はエテ合議国を継ぐ）---
    const w3200 = at(afterSplit, 3200);
    const ete = w3200.features.find((f) => f.attributes.name === 'エテ合議国');
    const teren = w3200.features.find((f) => f.attributes.name === 'テレン合議国');
    if (ete === undefined || teren === undefined) throw new Error('結ぶ対象が居ない');
    const built = buildMergeProposal({
      features: w3200.features,
      vertices: w3200.store,
      targetIds: [ete.id, teren.id],
      parentDecision: parentNone,
      propertyDecision: propertyInherit(ete.id),
      ids,
      reusable: createMergeVertexReuseCheck(afterSplit.histories, timePointYear(3200), calendar),
    });
    if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built).slice(0, 200));
    expect(built.proposal.vertexRemap.size).toBe(0);
    const afterMerge = applyMergeProposal(
      afterSplit,
      toMergeEditProposal(built.proposal, timePointYear(3200)),
      calendar,
    );
    const merge = classifyNewAnchors(afterSplit, afterMerge, 3200);
    // 直す前: idsOnly にランパ・ラナ小帝国・トランツィ湾・(ラナラヴィエン間隙不明国)・テレン北海の島
    // 01〜04/08 と、集約地物のデーレ共和国・ラヴィエンド・ウィル同君王国の 11 本が並んだ。
    expect(merge.idsOnly).toEqual([]);
    expect(merge.nothing).toEqual([]);
    // 増えるのは、結んだ国の 1 本だけ。消える 2 国の履歴は 3200 年に錨を足さず、その年に効いていた錨に
    // 3200 年の終わりを書いて終わる（結合で消える地物は、居なくなる区間だけ自分の系列から切る。B218）。
    // 直す前は、2 国の履歴に中身の無い 3200 年の錨を足していたので、3 本増えていた。
    expect(anchorCount(afterMerge) - anchorCount(afterSplit)).toBe(merge.shapeOrMembers.length);
    expect(merge.shapeOrMembers.length).toBe(1);
    for (const gone of [ete, teren]) {
      const entries = afterMerge.histories.find((h) => h.featureId === gone.id)!.series.entries;
      expect(entries.some((e) => e.start.year === 3200)).toBe(false);
      expect(entries.at(-1)?.end?.year).toBe(3200);
      expect(at(afterMerge, 3200).features.some((f) => f.id === gone.id)).toBe(false);
      expect(at(afterMerge, 3199).features.some((f) => f.id === gone.id)).toBe(true);
    }

    // 読み込みの検査も保存前の検査も何も言わず、保存して読み直しても同じ。
    expect(checkConsistency(afterMerge, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(afterMerge, calendar)).toEqual([]);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(afterMerge))));
    if (!isParsed(parsed)) throw new Error('保存した形が読めない');
    expect(projectsEqual(afterMerge, manifestToProject(parsed.manifest))).toBe(true);
  }, 120_000);
});
