// マニュアルの録画で使う、線情報を地図で押す所の選び方・作業メモへの書き足し・「表示 ▾」の種別ごとの見え方。
// 係争地の見本（20〜22）で作ったが、どれも見本に依らない汎用の部品。
//
//   - `clearLinePoint`（録画の外。`prepare` で使う）: 線情報の上で、ほかのどの頂点・辺の真ん中・ほかの線情報からも
//     離れた点を、始まりのファイルから選ぶ。鍵を開けた「選択」の道具は、押した所の近くの頂点を地物より先に掴み、
//     選んでいる地物の辺の真ん中（頂点を足す把手）も地物より先に掴む（`src/ui/map/live-hit-test.ts`）。面の境と
//     同じ座標に重ねた線（停戦線・砂の壁）は、頂点の近くを押すと面の頂点を掴むので、離れた所を押す。
//     ただし元データの線は頂点が細かく、鍵を開けたままではどこを押しても頂点を掴む（2026-12-11 の実測: 西サハラの
//     砂の壁で、いちばん離れた点でも 4 画素）。結果の `clearanceDeg` に縮尺を掛けて掴む半径と比べ、足りなければ
//     地図で押すのは鍵を閉じている間（頂点を掴まない）だけにし、鍵を開けた後は一覧の行で選ぶ。
//   - `deepInsidePoint`（録画の外）: 面情報の内側で、輪の辺からいちばん離れた点を選ぶ（地図で面を押す所）。
//   - `showMemo`（録画の区間）: 作業メモの節を開いて、見出しが欄の上の端に来るまで送る（長い作業メモを見せる）。
//   - `appendToMemo`（録画の区間）: 「選んだ地物」の作業メモの末尾に書き足す。`ctx.type` は欄の中身を全部選んでから
//     打つので、元の文を残して足すときはこちらを使う（欄を押し、Ctrl+End で末尾へ動かしてから 1 文字ずつ打つ）。
//   - `openDisplayMenu`・`toggleKindLabel`・`closeDisplayMenu`（録画の区間）: オプションバーの［表示 ▾］を開き、
//     「種別ごとの見え方」の行の［隠す］［薄くする］［目立たせる］を押す。この見え方は保存されない（FR-113）。

import { expect } from '@playwright/test';

import { FEATURE_KIND } from '../../src/domain/feature';
import type { VertexId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYear } from '../../src/domain/time/time-point';
import { FILTER_STRINGS } from '../../src/ui/discovery/strings';
import { featuresAt, verticesAt } from '../../src/ui/live-lookup';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import type { WorldPos } from '../helpers';

import type { ScenarioContext, StepOptions } from './recorder';

/** 経緯度の矩形（地図に入っている所に絞るのに使う）。 */
export interface LonLatBox {
  readonly west: number;
  readonly east: number;
  readonly south: number;
  readonly north: number;
}

/** {@link clearLinePoint} の結果。`clearanceDeg` は、いちばん近い邪魔物（頂点・辺の真ん中・ほかの線）までの度。 */
export interface LinePick {
  readonly at: WorldPos;
  readonly clearanceDeg: number;
}

type Segment = readonly [WorldPos, WorldPos];

function distanceToSegment(p: WorldPos, [a, b]: Segment): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / len2));
  return Math.hypot(p.lon - (a.lon + t * dx), p.lat - (a.lat + t * dy));
}

/**
 * 録画の外: `year` 年の線情報 `lineId` の上で、押しても線そのものが選ばれる点を選ぶ。邪魔物は、その年のすべての
 * 頂点・すべての辺の真ん中（面の輪と線の道）・ほかの線情報の辺。候補は線の各辺の 2〜8 割の所で、`within` に入る
 * ものから、邪魔物までの距離がいちばん大きい点を返す。経度の 180 度のまたぎは見ない（係争地の見本では起きない）。
 */
export function clearLinePoint(project: DomainProject, year: number, lineId: string, within: LonLatBox): LinePick {
  const time = timePointYear(year);
  const byId = verticesAt(project, time).byId;
  const at = (id: VertexId): WorldPos => {
    const v = byId.get(id);
    if (v === undefined) throw new Error(`${String(year)} 年に頂点 ${String(id)} が無い`);
    return v.coordinate;
  };
  const obstacles: WorldPos[] = [...byId.values()].map((v) => v.coordinate);
  const otherLines: Segment[] = [];
  let own: Segment[] | null = null;
  const segmentsOf = (path: readonly WorldPos[], closed: boolean): Segment[] => {
    const out: Segment[] = [];
    for (let i = 0; i + 1 < path.length; i += 1) out.push([path[i]!, path[i + 1]!]);
    if (closed && path.length > 2) out.push([path[path.length - 1]!, path[0]!]);
    return out;
  };
  for (const f of featuresAt(project, time)) {
    let segments: Segment[] = [];
    if (f.kind === FEATURE_KIND.Leaf) {
      segments = f.shape.rings.flatMap((r) => segmentsOf(r.vertexIds.map(at), true));
    } else if (f.kind === FEATURE_KIND.Line) {
      segments = segmentsOf(f.vertexIds.map(at), false);
      if (String(f.id) === lineId) own = segments;
      else otherLines.push(...segments);
    }
    for (const [a, b] of segments) obstacles.push({ lon: (a.lon + b.lon) / 2, lat: (a.lat + b.lat) / 2 });
  }
  if (own === null) throw new Error(`${String(year)} 年に線情報 ${lineId} が無い`);
  const inside = (p: WorldPos) => p.lon > within.west && p.lon < within.east && p.lat > within.south && p.lat < within.north;
  let best: LinePick | null = null;
  for (const [a, b] of own as Segment[]) {
    for (const t of [0.2, 0.3, 0.4, 0.6, 0.7, 0.8]) {
      const p = { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t };
      if (!inside(p)) continue;
      let clearance = Infinity;
      for (const o of obstacles) clearance = Math.min(clearance, Math.hypot(p.lon - o.lon, p.lat - o.lat));
      for (const s of otherLines) clearance = Math.min(clearance, distanceToSegment(p, s));
      if (best === null || clearance > best.clearanceDeg) best = { at: p, clearanceDeg: clearance };
    }
  }
  if (best === null) throw new Error(`線情報 ${lineId} の辺が、指定の矩形の中に無い`);
  return best;
}

/**
 * 録画の外: `year` 年の面情報（末端地物）`leafId` の内側で、輪の辺からいちばん離れた点を選ぶ（輪の外接矩形を
 * 60×60 に刻んだ格子の点から。内側かどうかは輪の全部の辺との交差の数の偶奇で見る）。地図で面を押す所に使う。
 * `clearanceDeg` は、いちばん近い辺までの度。経度の 180 度のまたぎは見ない。
 */
export function deepInsidePoint(project: DomainProject, year: number, leafId: string): LinePick {
  const time = timePointYear(year);
  const byId = verticesAt(project, time).byId;
  const feature = featuresAt(project, time).find((f) => String(f.id) === leafId);
  if (feature?.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(year)} 年に面情報 ${leafId} が無い`);
  const segments: Segment[] = feature.shape.rings.flatMap((r) => {
    const path = r.vertexIds.map((id) => {
      const v = byId.get(id);
      if (v === undefined) throw new Error(`${String(year)} 年に頂点 ${String(id)} が無い`);
      return v.coordinate;
    });
    return path.map((a, i): Segment => [a, path[(i + 1) % path.length]!]);
  });
  const lons = segments.map(([a]) => a.lon);
  const lats = segments.map(([a]) => a.lat);
  const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const crossesOddly = (p: WorldPos): boolean => {
    let odd = false;
    for (const [a, b] of segments) {
      if (a.lat > p.lat !== b.lat > p.lat && p.lon < a.lon + ((p.lat - a.lat) / (b.lat - a.lat)) * (b.lon - a.lon)) odd = !odd;
    }
    return odd;
  };
  let best: LinePick | null = null;
  const n = 60;
  for (let i = 1; i < n; i += 1) {
    for (let j = 1; j < n; j += 1) {
      const p = { lon: west + ((east - west) * i) / n, lat: south + ((north - south) * j) / n };
      if (!crossesOddly(p)) continue;
      let clearance = Infinity;
      for (const s of segments) clearance = Math.min(clearance, distanceToSegment(p, s));
      if (best === null || clearance > best.clearanceDeg) best = { at: p, clearanceDeg: clearance };
    }
  }
  if (best === null) throw new Error(`面情報 ${leafId} の内側に格子の点が無い`);
  return best;
}

/**
 * 「選んだ地物」の作業メモの末尾に `text` を書き足す（鍵を開けて地物を選んでいること）。節が畳まれていれば見出しを
 * 押して開き、欄を押して Ctrl+End で末尾へ動かしてから 1 文字ずつ打つ。打った後の欄が「元の文＋`text`」であることを
 * 確かめる。`options.label` は欄を押す操作に付く。
 */
export async function appendToMemo(
  ctx: ScenarioContext,
  text: string,
  options?: StepOptions & { readonly delayMs?: number },
): Promise<void> {
  const { page } = ctx;
  const panelBody = page.getByTestId('property-panel-body');
  const section = page.getByTestId('detail-document-section');
  const summary = page.getByTestId('detail-document-summary');
  await ctx.scrollUntilVisible(summary, panelBody);
  if ((await section.getAttribute('open')) === null) {
    await ctx.click(summary);
    await expect(section).toHaveAttribute('open', '');
  }
  const memo = page.getByTestId('detail-doc-textarea');
  await ctx.scrollUntilVisible(memo, panelBody);
  const before = await memo.inputValue();
  await ctx.click(memo, options);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: options?.delayMs ?? 45 });
  await expect(memo, '作業メモの末尾に書き足せたか（元の文が残っているか）').toHaveValue(before + text);
  await expect(summary).toHaveText(PROPERTY_STRINGS.detailDocumentTitleWithLength((before + text).length));
}

/**
 * 「選んだ地物」の作業メモの節を開き（畳まれていれば見出しを押す）、見出しが欄の上の端に来るまで欄をホイールで送って、
 * 作業メモをできるだけ多く見せる。長い作業メモは欄に収まらないので、`scrollUntilVisible` で本文の全部を
 * 見せようとすると止まる。`options.label` は最初の入力（見出しへ送るか、見出しを押す）に付く。
 */
export async function showMemo(ctx: ScenarioContext, options?: StepOptions): Promise<void> {
  const { page } = ctx;
  const panelBody = page.getByTestId('property-panel-body');
  const section = page.getByTestId('detail-document-section');
  const summary = page.getByTestId('detail-document-summary');
  await ctx.scrollUntilVisible(summary, panelBody, options);
  if ((await section.getAttribute('open')) === null) {
    await ctx.click(summary, options);
    await expect(section).toHaveAttribute('open', '');
  }
  const area = await panelBody.boundingBox();
  if (area === null) throw new Error('「選んだ地物」の欄が無い');
  await ctx.glide({ x: area.x + area.width / 2, y: area.y + area.height / 2 });
  for (let turn = 0; turn < 30; turn += 1) {
    const box = await summary.boundingBox();
    if (box === null) throw new Error('作業メモの見出しが無い');
    const gap = box.y - area.y - 4;
    if (gap <= 2) break;
    await page.mouse.wheel(0, Math.min(60, gap));
    await ctx.pause(120);
    const after = await summary.boundingBox();
    if (after !== null && Math.abs(after.y - box.y) < 1) break; // 欄の一番下まで送った
  }
}

/** オプションバーの［表示 ▾］を開く。 */
export async function openDisplayMenu(ctx: ScenarioContext, options?: StepOptions): Promise<void> {
  const button = ctx.page.getByTestId('option-display-button');
  await ctx.click(button, options);
  await expect(ctx.page.getByTestId('display-filter-kind-labels')).toBeVisible();
}

/** 開いている［表示 ▾］をもう一度押して閉じる。 */
export async function closeDisplayMenu(ctx: ScenarioContext, options?: StepOptions): Promise<void> {
  await ctx.click(ctx.page.getByTestId('option-display-button'), options);
  await expect(ctx.page.getByTestId('option-display-panel')).toBeHidden();
}

/** 種別ごとの見え方の 3 つのボタン。 */
export type KindLabelToggleName = 'hide' | 'dim' | 'emphasize';

const TOGGLE_TEXT: Readonly<Record<KindLabelToggleName, string>> = {
  hide: FILTER_STRINGS.kindLabelHide,
  dim: FILTER_STRINGS.kindLabelDim,
  emphasize: FILTER_STRINGS.kindLabelEmphasize,
};

/**
 * 開いている［表示 ▾］の「種別ごとの見え方」で、種別 `kindLabel` の行の［隠す］などを押す。行が見えている所に
 * 無ければ、先に中をホイールで送る。押した後のボタンが `on`（押されている）かどうかを確かめる。
 *
 * 2026-12-11 の実測では、この行が板より広く（板 346px に行 869px）、3 つのボタンが板の右の外に隠れて、板に横の
 * 巻き棒が出る（アプリの見た目の不具合として報告した）。ボタンが板の外にあれば、板の上でホイールを横に回して
 * 見せてから押す。直ってボタンが板に収まれば、横には回さない。
 */
export async function toggleKindLabel(
  ctx: ScenarioContext,
  kindLabel: string,
  toggle: KindLabelToggleName,
  on: boolean,
  options?: StepOptions,
): Promise<void> {
  const { page } = ctx;
  const panel = page.getByTestId('option-display-panel');
  const button = page.getByTestId(`display-filter-label-${toggle}-${kindLabel}`);
  await expect(button).toHaveText(TOGGLE_TEXT[toggle]);
  await ctx.scrollUntilVisible(page.getByTestId(`display-filter-label-row-${kindLabel}`), panel, options);
  for (let turn = 0; ; turn += 1) {
    const area = await panel.boundingBox();
    const box = await button.boundingBox();
    if (area === null || box === null) throw new Error('表示の板か、種別のボタンが無い');
    const left = area.x + 4;
    const right = area.x + area.width - 20; // 縦の巻き棒の分を空ける
    if (box.x >= left && box.x + box.width <= right) break;
    if (turn >= 40) throw new Error('40 回横に回しても、種別のボタンが表示の板の中に入らない');
    if (turn === 0) await ctx.glide({ x: area.x + area.width / 2, y: box.y + box.height / 2 });
    const need = box.x + box.width > right ? box.x + box.width - right : box.x - left;
    await page.mouse.wheel(Math.sign(need) * Math.min(80, Math.abs(need) + 4), 0);
    await ctx.pause(120);
  }
  await ctx.click(button);
  await expect(button).toHaveAttribute('aria-pressed', String(on));
}
