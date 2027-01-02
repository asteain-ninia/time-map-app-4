// 「検索して移動」（Ctrl+P）。地物名・年・コマンドを 1 つの欄で探す。絞り込みの規則は
// `jump-palette.ts`。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { buildForest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { selectActiveFeature } from '../../domain/selection';
import type { TimePoint } from '../../domain/time/time-point';
import { timePointYear } from '../../domain/time/time-point';

import { useRestoreFocusOnClose, wrapTabInside } from '../a11y/index';
import { useImeComposition } from '../ime-composition';
import { featuresAt, verticesAt } from '../live-lookup';
import { resolveDisplayFor } from '../map/display-resolution-cache';
import { hiddenReasonsUnderFilter } from '../map/filtered-display';
import { COMMAND_REFUSAL, type CommandRegistry, type CommandId } from '../shell/commands';
import { isViewOnlyRefusal, resolveCommandEnabled } from '../shell/permissions';
import { MENU_ITEM_LABELS } from '../shell/strings';
import { TIME_CHANGE_SOURCE, type MoveTime, type SessionStore } from '../state/store';
import { formatYear } from '../timeline/time-display';

import { buildQualifiers } from './ledger';
import {
  buildLedgerFeatures,
  anchorCountsOf,
  duplicateNamedIds,
  representativePoints,
} from './ledger-source';
import { JUMP_CANDIDATE_KIND, jumpCandidates, type JumpCandidate } from './jump-palette';
import { JUMP_STRINGS } from './strings';

export interface JumpPaletteProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly registry: CommandRegistry;
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  /** 開いているか（合成ルートがコマンドで開く）。 */
  readonly open: boolean;
  readonly onClose: () => void;
  /** 地物へ飛んだときに視点を合わせる（一覧の行と同じ 1 本）。 */
  readonly onFocusFeatureCamera?: (featureId: FeatureId) => void;
  /** 年を移る口。省略すると店の `setCurrentTime` を直接呼ぶ。 */
  readonly onMoveTime?: MoveTime;
  /** 「ほかに n 件」を選んだとき。入力した語を一覧の絞り込み欄へ入れてフォーカスを移す。 */
  readonly onShowInList?: (query: string) => void;
}

export function JumpPalette<S>(props: JumpPaletteProps<S>): JSX.Element | null {
  const {
    store,
    registry,
    getRoot,
    getTime,
    open,
    onClose,
    onFocusFeatureCamera,
    onMoveTime,
    onShowInList,
  } = props;
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const filter = useStore(store, (s) => s.filter);
  const displayControl = useStore(store, (s) => s.displayControl);
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  // 時間軸の範囲。範囲外の年は押せない候補にする。
  const timelineMin = useStore(store, (s) => s.timelineMin);
  const timelineMax = useStore(store, (s) => s.timelineMax);

  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ime = useImeComposition();
  const panelRef = useRef<HTMLDivElement | null>(null);
  // 閉じたら開いた所へ焦点を戻す。
  const { publishOpener } = useRestoreFocusOnClose(open, panelRef);
  /** 開くたびに 1 つ進む。コマンドの一覧を組み直す合図。 */
  const [openNonce, setOpenNonce] = useState(0);

  // 開くたびに空から始める。変換中に閉じると compositionend が来ないので、変換中のフラグもここで
  // 解除する。
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    setOpenNonce((n) => n + 1);
    ime.reset();
    inputRef.current?.focus();
  }, [open, ime]);

  // Escape キーは document で受け取る。入力欄だけで受け取ると、外を押してフォーカスが外れたときに
  // 閉じられない。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) === true) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      // 日本語変換を取り消す Escape では閉じない。
      if (ime.isComposingNative(e)) return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose, ime]);

  // ツール・モードが変わったら閉じる。候補の可否が変わるため。
  const contextRef = useRef({ mode, activeTool });
  useEffect(() => {
    const prev = contextRef.current;
    contextRef.current = { mode, activeTool };
    if (!open) return;
    if (prev.mode === mode && prev.activeTool === activeTool) return;
    onClose();
  }, [open, mode, activeTool, onClose]);

  /** 候補の地物。母集団と同名の見分け方は一覧と同じで、開いている間だけ作成する。 */
  const features = useMemo(() => {
    if (!open) return [];
    const root = getRoot();
    const time = getTime();
    const all = featuresAt(root, time);
    const resolution = resolveDisplayFor(root, time, displayControl);
    // 表示条件で隠れている地物も候補に出す。
    const hiddenReasons = hiddenReasonsUnderFilter(resolution, filter, all);
    const dup = duplicateNamedIds(all);
    const points =
      dup.size === 0
        ? new Map<FeatureId, { lon: number; lat: number }>()
        : representativePoints(all, verticesAt(root, time), dup);
    const ledgerFeatures = buildLedgerFeatures({
      features: all,
      anchorCounts: anchorCountsOf(root),
      hiddenReasons,
      points,
    });
    const byId = new Map(ledgerFeatures.map((f) => [f.id, f]));
    const qualifiers = buildQualifiers(ledgerFeatures, byId, buildForest(all));
    return ledgerFeatures.map((f) => ({
      id: f.id,
      name: f.name,
      qualifier: qualifiers.get(f.id) ?? null,
    }));
  }, [open, getRoot, getTime, domain, currentTime, filter, displayControl]);

  /**
   * 実行できるコマンド。
   *
   * 開くたびに組み直す。registry の中身は後から effect で埋まるので、[registry] だけに依存すると
   * 初回の空のまま止まる。可否は resolveCommandEnabled で見る。registry.isRunnable だけだと、
   * 閲覧モードで実行できない削除なども候補に出る。
   */
  const commands = useMemo(
    () =>
      (Object.keys(MENU_ITEM_LABELS) as CommandId[])
        .filter((id) =>
          resolveCommandEnabled(id, { runnable: registry.isRunnable(id), mode }),
        )
        .map((id) => ({ id: id as string, label: MENU_ITEM_LABELS[id] })),
    [registry, mode, openNonce],
  );

  const candidates = useMemo(
    () =>
      jumpCandidates({
        query,
        features,
        commands,
        yearLabel: (year) => JUMP_STRINGS.yearCandidate(formatYear(year)),
        timelineYears: { min: timelineMin.year, max: timelineMax.year },
        outOfTimelineLabel: (year, min, max) =>
          JUMP_STRINGS.yearOutOfTimeline(formatYear(year), formatYear(min), formatYear(max)),
        moreLabel: (count) => JUMP_STRINGS.more(count),
      }),
    [query, features, commands, timelineMin, timelineMax],
  );

  // 入力欄にフォーカスを残し、候補の種類にかかわらず矢印キーで選んだ行を表示する。
  const activeCandidateRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    activeCandidateRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open, candidates, active]);

  const run = useCallback(
    (candidate: JumpCandidate | undefined): void => {
      if (candidate === undefined) return;
      const s = store.getState();
      switch (candidate.kind) {
        case JUMP_CANDIDATE_KIND.Year:
          // 範囲外の年は押せない候補なので、鍵盤の Enter でも動かさない。
          if (candidate.outOfTimeline) break;
          // 未確定の入力があると、移る前に捨てるか聞く確認画面が出る（B1558）。その画面を
          // 閉じた後の戻り先を、コマンド候補と同じく欄を開く前の要素にする。
          publishOpener();
          (onMoveTime ?? s.setCurrentTime)(timePointYear(candidate.year), TIME_CHANGE_SOURCE.NumericJump);
          break;
        case JUMP_CANDIDATE_KIND.Feature:
          publishOpener();
          s.requestSelection(selectActiveFeature(s.selection, candidate.featureId),
            () => onFocusFeatureCamera?.(candidate.featureId));
          break;
        case JUMP_CANDIDATE_KIND.Command: {
          const id = candidate.commandId as CommandId;
          // 可否をここでも確かめる。registry.dispatch を直接呼ぶと、閲覧モードから削除が走る。
          if (!resolveCommandEnabled(id, { runnable: registry.isRunnable(id), mode })) {
            // 断る理由は打鍵と同じ判定で分ける（対象が無いだけのときに「読むだけ」と表示しない）。
            registry.reportRefusal(
              id,
              isViewOnlyRefusal(id, mode) ? COMMAND_REFUSAL.ViewOnly : COMMAND_REFUSAL.NotRunnable,
            );
            break;
          }
          // コマンドがパネルを開くとき、閉じた後の戻り先を、このパレットを開く前の要素にする。
          publishOpener();
          registry.dispatch(id);
          break;
        }
        case JUMP_CANDIDATE_KIND.More:
          // 「ほかに n 件」＝ 打った語で一覧を絞り込み、一覧へ焦点を移す。
          onShowInList?.(candidate.query);
          break;
      }
      onClose();
    },
    [store, registry, mode, onClose, onFocusFeatureCamera, onMoveTime, onShowInList, publishOpener],
  );

  if (!open) return null;

  return (
    <div
      className="jump-palette"
      role="dialog"
      aria-label={JUMP_STRINGS.title}
      data-testid="jump-palette"
      ref={panelRef}
      // 開いている間はショートカットキーを止めるので、Tab キーも背面の画面へ渡さない。
      onKeyDown={(e) => {
        if (panelRef.current !== null) wrapTabInside(e, panelRef.current);
      }}
    >
      <input
        ref={inputRef}
        type="text"
        className="jump-palette__input"
        data-testid="jump-palette-input"
        aria-label={JUMP_STRINGS.inputAria}
        placeholder={JUMP_STRINGS.placeholder}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        {...ime.handlers}
        onKeyDown={(e) => {
          // 日本語変換の Enter・Escape では、移動も閉じるもしない。
          if (ime.isComposing(e)) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((v) => Math.min(v + 1, Math.max(candidates.length - 1, 0)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((v) => Math.max(v - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            run(candidates[active]);
          }
        }}
      />
      {candidates.length === 0 ? (
        <p className="jump-palette__empty" data-testid="jump-palette-empty">
          {query.trim() === '' ? JUMP_STRINGS.commandPrefixHint : JUMP_STRINGS.noCandidate}
        </p>
      ) : (
        <ul className="jump-palette__list">
          {candidates.map((c, i) => (
            <li key={candidateKey(c)}>
              <button
                type="button"
                ref={i === active ? activeCandidateRef : undefined}
                className="jump-palette__item"
                data-testid={`jump-palette-item-${candidateKey(c)}`}
                data-kind={c.kind}
                aria-pressed={i === active}
                disabled={c.kind === JUMP_CANDIDATE_KIND.Year && c.outOfTimeline}
                onClick={() => run(c)}
              >
                <span className="jump-palette__item-label">{c.label}</span>
                {c.kind === JUMP_CANDIDATE_KIND.Feature && c.qualifier !== null && (
                  <span className="jump-palette__item-note">{c.qualifier}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="jump-palette__close"
        data-testid="jump-palette-close"
        onClick={onClose}
      >
        {JUMP_STRINGS.closeLabel}
      </button>
    </div>
  );
}

/** 候補の鍵。 */
function candidateKey(c: JumpCandidate): string {
  switch (c.kind) {
    case JUMP_CANDIDATE_KIND.Year:
      return `year-${String(c.year)}`;
    case JUMP_CANDIDATE_KIND.Feature:
      return c.featureId as unknown as string;
    case JUMP_CANDIDATE_KIND.Command:
      return c.commandId;
    case JUMP_CANDIDATE_KIND.More:
      return 'more';
  }
}
