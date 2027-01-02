// 録画中のホイール入力の計画。DOM のスクロール値を直接変えず、見える矩形と入力の結果だけで進める。
export interface ScrollBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface ScrollPoint { readonly x: number; readonly y: number }
export type ScrollVisibility = 'whole' | 'fit-or-center';

export interface ScrollPort {
  readonly readBoxes: () => Promise<{ area: ScrollBox; target: ScrollBox }>;
  readonly move: (point: ScrollPoint) => Promise<void>;
  readonly wheel: (delta: number) => Promise<void>;
  readonly pause: () => Promise<void>;
}

function clipToViewport(area: ScrollBox, viewport: { width: number; height: number }): ScrollBox {
  const x = Math.max(0, area.x), y = Math.max(0, area.y);
  return { x, y, width: Math.min(viewport.width, area.x + area.width) - x,
    height: Math.min(viewport.height, area.y + area.height) - y };
}

function inside(p: ScrollPoint, box: ScrollBox): boolean {
  return p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height;
}

const samePoint = (a: ScrollPoint, b: ScrollPoint): boolean => a.x === b.x && a.y === b.y;

/**
 * スクロール可能な欄の中にクリックする中心が来るか。クリック用の長い入力欄だけ、全体を同時に
 * 表示する条件を外せる。
 */
function scrollNeed(area: ScrollBox, box: ScrollBox, visibility: ScrollVisibility, margin: number): number {
  if (area.width <= 0 || area.height <= 0 || box.width <= 0 || box.height <= 0) {
    throw new Error('巻く欄か、見せる物が画面に無い');
  }
  const cx = box.x + box.width / 2;
  if (cx <= area.x || cx >= area.x + area.width) throw new Error('見せる物の中心が巻く欄の横幅の外にある');
  const bottom = area.y + area.height;
  if (box.height > area.height) {
    if (visibility === 'whole') throw new Error('見せる物が巻く欄より高いため、全体を一度には見せられない');
    const middle = box.y + box.height / 2;
    const inset = Math.min(margin, area.height / 4);
    // 欄の中心に来る方向へスクロールする。中心が内側なら、見切れた上下は無理に追わない。
    if (middle >= area.y + inset && middle <= bottom - inset) return 0;
    return middle - (area.y + area.height / 2);
  }
  // 余白は目標であって必須ではない。一番下までスクロールしたとき余白 4px がなくても、全体が
  // 表示領域に収まれば押せる。余白だけを求めて同じ所をスクロールし続けない。
  if (box.y >= area.y && box.y + box.height <= bottom) return 0;
  return box.y + box.height > bottom ? box.y + box.height - bottom : box.y - area.y;
}

/** 中の textarea などがホイールを受ける場合、欄の中の別の点を試す。 */
function wheelPoints(area: ScrollBox, target: ScrollBox, preferOutside: boolean): ScrollPoint[] {
  const cx = area.x + area.width / 2, cy = area.y + area.height / 2;
  const dx = Math.min(6, area.width / 4), dy = Math.min(6, area.height / 4);
  const points = [
    { x: cx, y: cy }, { x: area.x + dx, y: cy },
    { x: area.x + area.width - dx, y: cy }, { x: cx, y: area.y + dy },
    { x: cx, y: area.y + area.height - dy },
  ];
  return preferOutside ? [...points.filter(p => !inside(p, target)), ...points.filter(p => inside(p, target))] : points;
}

export async function scrollTargetIntoView(
  port: ScrollPort,
  options: { viewport: { width: number; height: number }; visibility: ScrollVisibility; deltaPx: number; marginPx: number; maxTurns: number },
): Promise<void> {
  let pointer: ScrollPoint | undefined;
  let previous: number | undefined;
  let stalled = 0;
  for (let turn = 0; ; turn++) {
    const { area: raw, target } = await port.readBoxes();
    const area = clipToViewport(raw, options.viewport);
    const need = scrollNeed(area, target, options.visibility, options.marginPx);
    if (need === 0) return;
    if (turn >= options.maxTurns) {
      throw new Error(`${options.maxTurns} 回巻いても、見せる物が欄の中に入らない（欄の高さ ${area.height}、物の高さ ${target.height}）`);
    }
    const relative = target.y - area.y;
    if (previous !== undefined && Math.abs(relative - previous) < 0.5) stalled++;
    else stalled = 0;
    const candidates = wheelPoints(area, target, options.visibility === 'fit-or-center');
    if (pointer === undefined || !inside(pointer, area) || stalled > 0) {
      // 内側の別の巻く物に当たっていた場合、同じ点で空回りしない。
      let point = candidates[stalled % candidates.length]!;
      if (pointer !== undefined && samePoint(pointer, point)) point = candidates[(stalled + 1) % candidates.length]!;
      await port.move(point);
      pointer = point;
    }
    previous = relative;
    // 全体が収まる場合、余分にスクロールする量が残りの高さを越えると反対側に見切れる。大きすぎる
    // 要素の中心を出す場合でも、中心の許容範囲を越えてスクロールしない。
    const room = target.height <= area.height ? area.height - target.height : area.height / 4;
    const extra = Math.min(options.marginPx, room);
    await port.wheel(Math.sign(need) * Math.min(options.deltaPx, Math.abs(need) + extra));
    await port.pause();
  }
}
