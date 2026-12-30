// 歴史の帯。canvas 1 枚に描き、歴史の錨ごとの要素は作らない。5 万個あっても重くならない。
//
// 混んでいる所を押すと 1 段拡大し、それ以上分かれなければ一覧を出す。`[` と `]`、ボタンでも前後へ
// 移れる。

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import type { AnchorEntry } from '../../domain/anchor-series';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import {
  LANE_DENSE_ACTION,
  LANE_HIT,
  densityRatio,
  fitLaneLabels,
  laneDenseAction,
  laneLabelSlots,
  laneTimeAtPixel,
  laneHitTest,
  runSegments,
  yearAtPixel,
  zoomLaneStep,
  type AnchorLaneAggregate,
  type AnchorLaneSource,
  type LaneLabel,
} from '../time/anchor-lane';
import { railTicks } from '../time/rail-ticks';
import { useDismissable } from '../shell/use-dismissable';
import type { TimeBarView } from '../time/timebar';

import { RAIL_STRINGS } from './rail-strings';
import { formatTimePoint } from './time-display';

/** 束の吹き出しに並べる行の上限（素性欄の錨表と同じ「前後 12 本」の考え方）。 */
export const BUNDLE_MAX_ROWS = 12;

/** 束の吹き出しの中身。 */
export interface LaneBundle {
  /** 吹き出しの横位置（画面座標）。 */
  readonly clientX: number;
  /** レーンの上端（画面座標）。吹き出しはこの上に出す。 */
  readonly laneTop: number;
  /** その範囲の歴史の錨（先頭 {@link BUNDLE_MAX_ROWS} 個）。 */
  readonly rows: readonly AnchorEntry[];
  /** その範囲の総数（行数より多いことがある）。 */
  readonly count: number;
  /** 見出しに出す年。 */
  readonly nearLabel: string;
}

export interface AnchorLaneProps {
  readonly source: AnchorLaneSource;
  readonly aggregate: AnchorLaneAggregate;
  readonly entries: readonly AnchorEntry[];
  /** 歴史の錨の名前（`entries` と同じ順）。帯に入るものだけを出す。 */
  readonly names: readonly string[];
  readonly view: TimeBarView;
  readonly calendar: Calendar;
  /** 目盛りの目標本数（RailTicks と同じ値）。 */
  readonly targetTicks?: number;
  /** 選んでいる地物があるか（無いときは淡い 1 行を出す）。 */
  readonly hasSelection: boolean;
  /** 歴史の錨が時間軸の左端にしか無いときの、その時点。ほかは null。 */
  readonly onlyOrigin: TimePoint | null;
  /** その年へ移動する。 */
  readonly onJumpTo: (time: TimePoint) => void;
  /** 空の帯へ移る。押した時期が窓の端の途中なら移動の続きでその時期の始めを表示する。 */
  readonly onJumpToEmpty?: (time: TimePoint) => void;
  /** 表示範囲を差し替える（1 段拡大）。 */
  readonly onView: (next: TimeBarView) => void;
  /** 当たり判定にかかった時間を控える（観測）。 */
  readonly onHitTestMs: (ms: number) => void;
  /** レーンの高さ（px）を控える（観測）。 */
  readonly onLaneHeight: (px: number) => void;
  /**
   * 変わったら一覧を閉じる文字列（モード・ツール・プロジェクト・選択）。年は入れない。入れると、
   * 再生中にすぐ閉じる。
   */
  readonly closeKey: string;
  /** 一覧の開閉を伝える。 */
  readonly onPopoverOpenChange?: ((open: boolean) => void) | undefined;
  /** 右クリック。無ければ何もしない。 */
  readonly onContextMenuAt?: ((request: LaneContextRequest) => void) | undefined;
  /** 描いた名前を伝える（`getAnchorLaneLabels`）。canvas の中身はテストから読めないため。 */
  readonly onLabelsDrawn?: ((labels: readonly LaneLabel[]) => void) | undefined;
}

/**
 * 右クリックした所。印の上なら歴史の錨、ほかは年。2 個以上が重なる所は、どれを指したか
 * 決まらないので、年として扱う。
 */
export type LaneContextRequest =
  | {
      readonly kind: 'anchor';
      readonly clientX: number;
      readonly clientY: number;
      readonly entry: AnchorEntry;
    }
  | {
      readonly kind: 'empty';
      readonly clientX: number;
      readonly clientY: number;
      /** 押した年（`yearAtPixel`）。 */
      readonly time: TimePoint;
      /** 押した位置（レーンの左端からの px）。左端にする操作が使う。 */
      readonly px: number;
    };

/** 描く色。CSS のカスタムプロパティから読む（配色の真実源を CSS 側に置く）。 */
interface LaneColors {
  readonly bar: string;
  readonly mark: string;
  readonly dense: string;
  /** 錨の名前の札の文字。 */
  readonly label: string;
  /** 札の文字の大きさと書体（`ctx.font` へそのまま渡す）。 */
  readonly labelFont: string;
}

function readColors(el: HTMLElement): LaneColors {
  const style = getComputedStyle(el);
  const pick = (name: string, fallback: string): string => {
    const v = style.getPropertyValue(name).trim();
    return v === '' ? fallback : v;
  };
  return {
    bar: pick('--rail-lane-bar', '#c7ccd4'),
    mark: pick('--rail-lane-mark', '#2f6fb5'),
    dense: pick('--rail-lane-dense', '#1f4d80'),
    label: pick('--rail-lane-label', '#1f2733'),
    labelFont: `${pick('--rail-lane-label-size', '11px')} ${style.fontFamily === '' ? 'sans-serif' : style.fontFamily}`,
  };
}

export function AnchorLane(props: AnchorLaneProps): JSX.Element {
  const {
    source,
    aggregate,
    entries,
    names,
    view,
    calendar,
    targetTicks = 10,
    hasSelection,
    onlyOrigin,
    onJumpTo,
    onJumpToEmpty = onJumpTo,
    onView,
    onHitTestMs,
    onLaneHeight,
    closeKey,
    onPopoverOpenChange,
    onContextMenuAt,
    onLabelsDrawn,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bundleRef = useRef<HTMLDivElement | null>(null);
  const [bundle, setBundle] = useState<LaneBundle | null>(null);
  const closeBundle = useCallback(() => {
    setBundle(null);
  }, []);

  // 一覧を閉じるきっかけ。外を押す・Escape・`closeKey` が変わる・表示範囲か歴史の錨が変わる。
  const viewKey = `${String(view.min as number)}|${String(view.max as number)}|${String(view.pixelLength)}`;
  useDismissable({
    open: bundle !== null,
    close: closeBundle,
    closeKey: `${closeKey}|${viewKey}|${String(source.starts.length)}`,
    insideRefs: [bundleRef],
    onOpenChange: onPopoverOpenChange,
  });

  // 何も無いときの文は 3 通り。歴史の錨が左端にしか無いときも出す。
  const emptyText =
    !hasSelection
      ? RAIL_STRINGS.laneEmptyNoSelection
      : source.starts.length === 0
        ? RAIL_STRINGS.laneEmptyNoAnchors
        : onlyOrigin !== null
          ? RAIL_STRINGS.laneEmptyOnlyOrigin(formatTimePoint(onlyOrigin))
          : null;
  const emptyKind =
    !hasSelection
      ? 'no-selection'
      : source.starts.length === 0
        ? 'no-anchors'
        : onlyOrigin !== null
          ? 'only-origin'
          : 'none';

  // 帯の大きさ。ウィンドウが低いと高さが縮むので、高さと `devicePixelRatio` の変化でも測り直す。
  const [metrics, setMetrics] = useState({ width: 0, height: 0, dpr: 1 });
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const parent = canvas.parentElement;
    if (parent === null) return;
    let mq: MediaQueryList | null = null;
    const measure = (): void => {
      const rect = parent.getBoundingClientRect();
      const width = Math.max(0, Math.round(rect.width));
      const height = Math.max(0, Math.round(rect.height));
      const dpr = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      onLaneHeight(height);
      setMetrics((prev) =>
        prev.width === width && prev.height === height && prev.dpr === dpr
          ? prev
          : { width, height, dpr },
      );
      armDpr(dpr);
    };
    const armDpr = (dpr: number): void => {
      if (typeof window.matchMedia !== 'function') return;
      const next = window.matchMedia(`(resolution: ${String(dpr)}dppx)`);
      if (mq !== null) mq.removeEventListener('change', onDprChange);
      mq = next;
      mq.addEventListener('change', onDprChange);
    };
    const onDprChange = (): void => {
      measure();
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(parent);
    return () => {
      ro.disconnect();
      if (mq !== null) mq.removeEventListener('change', onDprChange);
    };
  }, [onLaneHeight]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const { width, height, dpr } = metrics;
    if (width === 0 || height === 0) return;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    canvas.style.width = `${String(width)}px`;
    canvas.style.height = `${String(height)}px`;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const colors = readColors(canvas);

    // ①存続している期間の細い帯。空白の期間は塗らない。
    const midY = Math.round(height / 2);
    ctx.fillStyle = colors.bar;
    const segments = runSegments(source, view);
    for (const seg of segments) {
      ctx.fillRect(seg.startPx, midY - 1, Math.max(1, seg.endPx - seg.startPx), 2);
    }
    // 存在の終わりの印。歴史の錨の印と見分けられるよう、縦の棒にする。
    for (const seg of segments) {
      if (!seg.closed) continue;
      const half = Math.min(6, Math.floor(height / 2) - 1);
      ctx.fillRect(Math.max(0, seg.endPx - 1), midY - half, 2, half * 2);
    }

    // 歴史の錨の名前。印の右から、帯の線の上に描く。線は、文字の下だけ切る。何も無いときの文が
    // 出ている間は描かない。
    const markHalf = Math.min(5, Math.floor(height / 2) - 1);
    let labels: readonly LaneLabel[] = [];
    if (emptyText === null && names.length > 0) {
      ctx.font = colors.labelFont;
      const slots = laneLabelSlots(source, view, markHalf, width);
      labels = fitLaneLabels(slots, (i) => names[i] ?? '', (text) => ctx.measureText(text).width);
      ctx.fillStyle = colors.label;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const label of labels) {
        ctx.clearRect(label.x - 2, midY - 1, label.width + 4, 2);
        ctx.fillText(label.text, label.x, midY);
      }
    }
    onLabelsDrawn?.(labels);

    // 列ごとの印と濃さ。
    const counts = aggregate.counts;
    const maxCount = aggregate.maxCount;
    for (let x = 0; x < aggregate.width; x += 1) {
      const c = counts[x] as number;
      if (c === 0) continue;
      if (c === 1) {
        // 菱形の印。
        ctx.fillStyle = colors.mark;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, midY - markHalf);
        ctx.lineTo(x + 0.5 + markHalf, midY);
        ctx.lineTo(x + 0.5, midY + markHalf);
        ctx.lineTo(x + 0.5 - markHalf, midY);
        ctx.closePath();
        ctx.fill();
        continue;
      }
      // 2 本以上は高さと濃さで件数を出す縦棒（個別の印は描かない）。
      const ratio = densityRatio(c, maxCount);
      const barHeight = Math.max(4, Math.round(ratio * (height - 4)));
      ctx.globalAlpha = 0.45 + 0.55 * ratio;
      ctx.fillStyle = colors.dense;
      ctx.fillRect(x, midY - barHeight / 2, 1, barHeight);
      ctx.globalAlpha = 1;
    }
  }, [source, aggregate, view, metrics, names, emptyText, onLabelsDrawn]);

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      // 左ボタンだけ。右クリックはメニューを開くので、年を動かさない。
      if (e.button !== 0) return;
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const started = performance.now();
      const hit = laneHitTest(source, view, px);
      onHitTestMs(performance.now() - started);

      if (hit.kind === LANE_HIT.None) {
        // 印の無い所は、出ている目盛りの単位で移る。
        const unit = railTicks(view, calendar, targetTicks)[0]?.unit ?? 'year';
        onJumpToEmpty(laneTimeAtPixel(px, view, calendar, unit));
        return;
      }
      if (hit.kind === LANE_HIT.Single) {
        const entry = entries[hit.firstIndex];
        if (entry !== undefined) onJumpTo(entry.start);
        return;
      }
      // 2 本以上 ―― まだほどけるなら 1 段拡大、ほどけないなら束の吹き出し（規則 6）。
      if (laneDenseAction(source, view, hit, calendar) === LANE_DENSE_ACTION.Zoom) {
        onView(zoomLaneStep(view, px, calendar));
        return;
      }
      const rows = entries.slice(hit.firstIndex, hit.firstIndex + Math.min(hit.count, BUNDLE_MAX_ROWS));
      const near = entries[hit.firstIndex];
      setBundle({
        clientX: e.clientX,
        laneTop: rect.top,
        rows,
        count: hit.count,
        nearLabel: near === undefined ? '' : formatTimePoint(near.start),
      });
    },
    [source, view, entries, calendar, targetTicks, onJumpTo, onJumpToEmpty, onView, onHitTestMs],
  );

  const handleContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      if (onContextMenuAt === undefined) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const hit = laneHitTest(source, view, px);
      const entry = hit.kind === LANE_HIT.Single ? entries[hit.firstIndex] : undefined;
      if (entry !== undefined) {
        onContextMenuAt({ kind: 'anchor', clientX: e.clientX, clientY: e.clientY, entry });
        return;
      }
      onContextMenuAt({
        kind: 'empty',
        clientX: e.clientX,
        clientY: e.clientY,
        time: yearAtPixel(px, view, calendar),
        px,
      });
    },
    [onContextMenuAt, source, view, entries, calendar],
  );

  // 案内の文が省略記号で切れても全文を読めるよう、canvas の title にも入れる。
  const laneTitle = !hasSelection ? RAIL_STRINGS.laneEmptyNoSelection : (emptyText ?? RAIL_STRINGS.laneLabel);

  return (
    <div className="rail__lane" data-testid="rail-lane">
      <canvas
        ref={canvasRef}
        className="rail__lane-canvas"
        data-testid="anchor-lane"
        role="img"
        aria-label={laneTitle}
        title={laneTitle}
        onPointerDown={handlePointerDown}
        onContextMenu={handleContextMenu}
      />
      {emptyText !== null && (
        <div className="rail__lane-texts" title={laneTitle}>
          <p className="rail__lane-empty" data-testid="anchor-lane-empty" data-kind={emptyKind}>
            {emptyText}
          </p>
        </div>
      )}
      {bundle !== null && (
        <div
          ref={bundleRef}
          className="rail__bundle"
          data-testid="anchor-bundle"
          /* 画面の座標で置く。帯の中に置くと、`overflow: hidden` で切れて押せない。 */
          style={{
            '--rail-bundle-x': `${String(Math.round(bundle.clientX))}px`,
            bottom: `${String(Math.round(window.innerHeight - bundle.laneTop + 4))}px`,
          } as CSSProperties}
          role="group"
          aria-label={RAIL_STRINGS.bundleTitle(bundle.nearLabel, bundle.count)}
          data-press-screen
        >
          <div className="rail__bundle-head" data-testid="anchor-bundle-title">
            {RAIL_STRINGS.bundleTitle(bundle.nearLabel, bundle.count)}
          </div>
          <ul className="rail__bundle-list">
            {bundle.rows.map((entry) => (
              <li key={entry.anchor.id}>
                <button
                  type="button"
                  data-testid={`anchor-bundle-row-${entry.anchor.id}`}
                  onClick={() => {
                    onJumpTo(entry.start);
                    closeBundle();
                  }}
                >
                  {formatTimePoint(entry.start)}
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="rail__bundle-close"
            data-testid="anchor-bundle-close"
            onClick={closeBundle}
          >
            {RAIL_STRINGS.bundleClose}
          </button>
        </div>
      )}
    </div>
  );
}
