// B178: 0 年以外の年で 1 件消したとき、色の変わらない地物に錨を作らない。
//
// 消すと隣り合いが変わるので塗り直しの引き金は引かれるが、塗り直し（`computeColorPlan` の保つ決まり。
// 4 回目のバグ狩りの 1-6）は、前から自動の配色でパレットの色のままぶつからない面の色を保つ。保たれた面は
// 色が変わらないので、塗り直しの命令に載らず、見ている年の錨も差し込まれない。
// 色が本当に変わる面（パレットに無い色で塗られていた面）だけが、その年から色を書き替えられて錨を持つ。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { DEFAULT_PALETTE, computeColorPlanFor } from '../../domain/coloring';
import { buildAdjacencyFromLeaves } from '../../domain/coloring/adjacency-from-features';
import { deriveSelectedColor } from '../../domain/coloring/color-math';
import { createHistory, execute, undo } from '../../domain/command/history';
import { rewriteFeatureColorsAtTime } from '../../domain/editing/recolor-at-time';
import { FEATURE_KIND, createLeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { createDeleteFeatureCommandForRoot } from '../delete-feature-command';
import { buildSyntheticProject } from '../e2e/synthetic-project';
import { buildEmptyProject } from '../file-ops/index';
import { featuresAt, verticesAt } from '../live-lookup';

import { maybeComposeAutoRecolor } from './recolor-binding';

const calendar = getCalendar('gregorian');
const Y0 = timePointYear(0);
const Y3000 = timePointYear(3000);

/** 全系列の錨の本数（利用者から見える「錨の数」）。 */
function anchorCount(root: DomainProject): number {
  return root.histories.reduce((n, h) => n + h.series.entries.length, 0);
}

/** 系列ごとの錨の始まりの年。 */
function startsById(root: DomainProject): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const h of root.histories) {
    out.set(
      String(h.featureId),
      h.series.entries.map((e) => e.start.year),
    );
  }
  return out;
}

/**
 * 東西に並んで辺を共有する 10×10 の四角を `count` 個（最上位、全部が自動の配色、錨は 0 年の 1 本）。
 * 隣どうしは右辺と左辺の頂点 id を共有するので、隣り合いの図に辺が立つ。
 */
function touchingStrip(count: number, fill: string, selected: string): DomainProject {
  const histories: FeatureHistory[] = [];
  const color = createColorInfo(true, fill, selected, '#333333');
  for (let i = 0; i < count; i += 1) {
    const x = i * 10;
    // 左辺の頂点は前の四角の右辺（同じ id）。
    const sw = createVertex(asVertexId(`v${String(i)}-s`), { lon: x, lat: 0 });
    const nw = createVertex(asVertexId(`v${String(i)}-n`), { lon: x, lat: 10 });
    const se = createVertex(asVertexId(`v${String(i + 1)}-s`), { lon: x + 10, lat: 0 });
    const ne = createVertex(asVertexId(`v${String(i + 1)}-n`), { lon: x + 10, lat: 10 });
    const vertices = [sw, se, ne, nw];
    const id = asFeatureId(`S${String(i)}`);
    const feature = createLeafFeature(
      id,
      createBasicAttributes(`面${String(i)}`, 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId(`r${String(i)}`), vertices.map((v) => v.id))]),
    );
    const anchor = createAnchor(asAnchorId(`a${String(i)}`), {
      features: [feature],
      vertices: createVertexStore(vertices),
    });
    histories.push({ featureId: id, series: { entries: [createAnchorEntry(anchor, Y0)] } });
  }
  return { ...buildEmptyProject(), histories };
}

/** 0 年の姿で自動の配色の答えを計算し、0 年の錨に書き込む（塗り直しの答えと同じ色にそろえる）。 */
function paintConsistentlyAtYear0(root: DomainProject): DomainProject {
  const features = featuresAt(root, Y0);
  const graph = buildAdjacencyFromLeaves(features, verticesAt(root, Y0));
  const enabled = new Map<FeatureId, boolean>();
  for (const f of features) if (f.kind === FEATURE_KIND.Leaf) enabled.set(f.id, f.color.autoColorEnabled);
  const plan = computeColorPlanFor(graph, DEFAULT_PALETTE, enabled);
  const writes = [...plan].map(([featureId, p]) => ({
    featureId,
    color: createColorInfo(true, p.fillColor, p.selectedColor, '#333333'),
  }));
  return { ...root, histories: rewriteFeatureColorsAtTime(root.histories, writes, Y0, calendar) };
}

function deleteAt(root: DomainProject, id: string, year: number) {
  const command = createDeleteFeatureCommandForRoot(root, asFeatureId(id));
  expect(command).not.toBeNull();
  const wrapped = maybeComposeAutoRecolor(command!, root, timePointYear(year));
  const history = execute(createHistory(root, 10), wrapped).history;
  return { command: command!, wrapped, after: history.state, history };
}

describe('B178: 0 年以外の年で 1 件消しても、色の変わらない地物に錨はできない', () => {
  it('辺を共有する 6 面（色は塗り直しの答えどおり）: 3000 年に 3 番目を消しても、残りの錨は 0 年の 1 本のまま。取り消しで元に戻る', () => {
    const root = paintConsistentlyAtYear0(touchingStrip(6, '#000000', '#000000'));
    expect(anchorCount(root)).toBe(6);
    // そろえた色はパレットの色で、隣どうしはぶつからない（S0 から順に 2 色が交互）。
    const fills = featuresAt(root, Y0).map((f) => f.color.fillColor);
    expect(new Set(fills).size).toBe(2);
    expect(fills.every((c) => DEFAULT_PALETTE.baseColors.includes(c))).toBe(true);

    // S2 を消すと、全部を最小の番号から詰め直す古い決まりでは S3 から先の色が入れ替わり（1-6 を直す前の形）、
    // 3 面に 3000 年の錨ができた。保つ決まりでは、どの面もぶつからないのでそのまま。
    const { command, wrapped, after, history } = deleteAt(root, 'S2', 3000);
    // 塗り直す面が無いので、命令は削除だけ（塗り直しの単位を抱えない）。
    expect(wrapped).toBe(command);
    expect(featuresAt(after, Y3000).map((f) => String(f.id))).toEqual(['S0', 'S1', 'S3', 'S4', 'S5']);
    // 残りの 5 面の錨は 0 年の 1 本のまま（3000 年の錨は増えない）。
    expect(anchorCount(after)).toBe(5);
    for (const [id, starts] of startsById(after)) {
      expect(starts, id).toEqual([0]);
    }
    // 色も変わらない。
    expect(featuresAt(after, Y3000).map((f) => f.color)).toEqual(
      featuresAt(root, Y0).filter((f) => String(f.id) !== 'S2').map((f) => f.color),
    );
    expect(undo(history).history.state).toBe(root);
  });

  it('色が本当に変わる面だけが 3000 年の錨を持つ: パレットに無い色で塗られた 6 面のうち真ん中を消すと、残り 5 面は塗り直されて錨が 2 本になる（色が変わるので今の決まりどおり）', () => {
    // 塗り直しの答えと違う色（パレットに無い）は保てないので、残りの全部が色を書き替えられる。
    const root = touchingStrip(6, '#90caf9', '#ffb300');
    const { command, wrapped, after } = deleteAt(root, 'S3', 3000);
    expect(wrapped).not.toBe(command);
    expect(anchorCount(after)).toBe(10);
    for (const f of featuresAt(after, Y3000)) {
      expect(DEFAULT_PALETTE.baseColors.includes(f.color.fillColor), String(f.id)).toBe(true);
      expect(f.color.selectedColor).toBe(deriveSelectedColor(f.color.fillColor));
    }
    // 0 年の色は書き替えない（過去の編集）。
    for (const f of featuresAt(after, Y0)) expect(f.color.fillColor).toBe('#90caf9');
  });

  it('色のそろった 6 面のうち 1 面だけパレットに無い色: 3000 年に別の面を消すと、その 1 面だけが錨を持つ', () => {
    const consistent = paintConsistentlyAtYear0(touchingStrip(6, '#000000', '#000000'));
    const root: DomainProject = {
      ...consistent,
      histories: rewriteFeatureColorsAtTime(
        consistent.histories,
        [{ featureId: asFeatureId('S5'), color: createColorInfo(true, '#90caf9', '#ffb300', '#333333') }],
        Y0,
        calendar,
      ),
    };
    expect(anchorCount(root)).toBe(6);
    const { command, wrapped, after } = deleteAt(root, 'S2', 3000);
    expect(wrapped).not.toBe(command);
    expect(anchorCount(after)).toBe(6); // 5 面 ＋ S5 の 3000 年の錨。
    for (const [id, starts] of startsById(after)) {
      expect(starts, id).toEqual(id === 'S5' ? [0, 3000] : [0]);
    }
    const s5 = featuresAt(after, Y3000).find((f) => String(f.id) === 'S5')!;
    expect(DEFAULT_PALETTE.baseColors.includes(s5.color.fillColor)).toBe(true);
  });

  it('合成データ 300 件（隣り合わない。パレットに無い色）を色をそろえてから 3000 年に 1 件消す: 錨は増えない', () => {
    const raw = buildSyntheticProject(buildEmptyProject(), 300);
    // そろえる前（B178 の報告の形）: 全部が塗り直され、残り 299 件に 3000 年の錨ができる。
    const before = deleteAt(raw, 'syn-0010', 3000);
    expect(anchorCount(before.after)).toBe(299 * 2);
    // そろえた後: 塗り直す面が無く、錨は増えない。
    const root = paintConsistentlyAtYear0(raw);
    expect(anchorCount(root)).toBe(300);
    const { command, wrapped, after } = deleteAt(root, 'syn-0010', 3000);
    expect(wrapped).toBe(command);
    expect(anchorCount(after)).toBe(299);
  });
});
