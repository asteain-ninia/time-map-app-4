// マニュアルの録画で使う、面の内側の押す所の選び方・作業メモへの書き足し・「深さ ▾」・「表示 ▾」の種別ごとの見え方。
// どれも見本に依らない汎用の部品。
//
//   - `deepInsidePoint`（録画の外）: 面情報の内側で、輪の辺からいちばん離れた点を選ぶ（地図で面を押す所）。
//   - `showMemo`（録画の区間）: 作業メモの節を開いて、見出しが欄の上の端に来るまで送る（長い作業メモを見せる）。
//   - `appendToMemo`（録画の区間）: 「選んだ地物」の作業メモの末尾に書き足す。`ctx.type` は欄の中身を全部選んでから
//     打つので、元の文を残して足すときはこちらを使う（欄を押し、Ctrl+End で末尾へ動かしてから 1 文字ずつ打つ）。
//   - `raiseDepthToOne`（録画の区間）: オプションバーの［深さ ▾］で、地図の深さを 0 から 1 にする。
//   - `openDisplayMenu`・`toggleKindLabel`・`closeDisplayMenu`（録画の区間）: オプションバーの［表示 ▾］を開き、
//     「種別ごとの見え方」の行の［非表示］［薄く表示］［強調］を押す。この見え方は保存されない（FR-113）。

import { expect } from '@playwright/test';

import { FEATURE_KIND } from '../../src/domain/feature';
import type { DomainProject } from '../../src/domain/persistence/index';
import { timePointYear } from '../../src/domain/time/time-point';
import { FILTER_STRINGS } from '../../src/ui/discovery/strings';
import { DISPLAY_CONTROL_STRINGS } from '../../src/ui/shell/strings';
import { featuresAt, verticesAt } from '../../src/ui/live-lookup';
import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import type { WorldPos } from '../helpers';

import type { ScenarioContext, StepOptions } from './recorder';

/** {@link deepInsidePoint} の結果。`clearanceDeg` は、いちばん近い辺までの度。 */
export interface InsidePick {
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
 * 録画対象外: `year` 年の面情報（末端地物）`leafId` の内側で、輪の辺から最も離れた点を選ぶ（輪の外接矩形を 60
 * ×60 に分割した格子点から選び、内側かどうかは輪のすべての辺との交差数の偶奇で判定する）。地図で面を押す
 * 処理に使う。`clearanceDeg` は最も近い辺までの距離（度）。経度 180 度のまたぎは考慮しない。
 */
export function deepInsidePoint(project: DomainProject, year: number, leafId: string): InsidePick {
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
  let best: InsidePick | null = null;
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
 * 「選んだ地物」の作業メモの末尾に `text` を追記する（鍵を開けて地物を選んでいること）。セクションが
 * 折りたたまれていれば見出しを押して開き、入力欄をクリックして Ctrl+End で末尾へ移動してから 1 文字ずつ入力する。
 * 入力後の内容が「元の文＋`text`」であることを確認する。`options.label` は入力欄をクリックする操作に付く。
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
  // パネル本体より高い入力欄は全体を同時に表示できない。クリックする中心が欄の中に入っていれば
  // 追記できる。
  await ctx.scrollUntilVisible(memo, panelBody, { visibility: 'fit-or-center' });
  const before = await memo.inputValue();
  await ctx.click(memo, options);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: options?.delayMs ?? 45 });
  await expect(memo, '作業メモの末尾に書き足せたか（元の文が残っているか）').toHaveValue(before + text);
  await expect(summary).toHaveText(PROPERTY_STRINGS.detailDocumentTitleWithLength((before + text).length));
}

/**
 * 「選んだ地物」の作業メモのセクションを開き（折りたたまれていれば見出しを押す）、見出しが欄の上端に来るまで
 * ホイールでスクロールして、作業メモをできるだけ多く見せる。長い作業メモは欄に収まらないので、`scrollUntilVisible` で
 * 本文全体を表示しようとすると止まる。`options.label` は最初の入力（見出しへのスクロール、または見出しの押下）に
 * 付く。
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

/**
 * オプションバーの［深さ ▾］を開き、［＋］で地図の深さを 0 から 1 にして閉じる（下位領域が分かれて見える）。
 * 動画の記録の名前は「深さを開く」「深さを 1 に」。
 */
export async function raiseDepthToOne(ctx: ScenarioContext): Promise<void> {
  const { page } = ctx;
  const button = page.getByTestId('option-depth-button');
  await ctx.click(button, { label: '深さを開く' });
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await ctx.pause(500);
  await ctx.click(page.getByRole('button', { name: DISPLAY_CONTROL_STRINGS.globalDepthUpLabel, exact: true }), { label: '深さを 1 に' });
  await expect(page.getByTestId('global-depth-readout')).toContainText(`${DISPLAY_CONTROL_STRINGS.globalDepthLabel}: 1`);
  await ctx.pause(800);
  await ctx.click(button);
  await expect(button).toHaveAttribute('aria-expanded', 'false');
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
 * 開いている［表示 ▾］の「種別ごとの見え方」で、種別 `kindLabel` の行の［非表示］などを押す。行が表示範囲に
 * 無ければ、先に中をホイールでスクロールする。押す前に、ボタンがパネルの横幅に収まっていることを確認する（B340:
 * 行がパネルより広がってボタンが右の外側に隠れた）。押した後のボタンが `on`（押された状態）かどうかを確認する。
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
  const area = await panel.boundingBox();
  const box = await button.boundingBox();
  if (area === null || box === null) throw new Error('表示の板か、種別のボタンが無い');
  if (box.x < area.x || box.x + box.width > area.x + area.width) {
    throw new Error(
      `種別のボタンが表示の板の横の幅からはみ出している（板 ${area.x}〜${area.x + area.width}、ボタン ${box.x}〜${box.x + box.width}）`,
    );
  }
  await ctx.click(button);
  await expect(button).toHaveAttribute('aria-pressed', String(on));
}
