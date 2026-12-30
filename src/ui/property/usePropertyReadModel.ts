// 素性欄の生の選択から、現在時点の表示判断と読み取り専用の値をまとめる。
import { useCallback, useMemo } from 'react';
import { useStore } from 'zustand';
import type { AnchorSeries } from '../../domain/anchor-series';
import { FEATURE_KIND } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { ownerLookupFromMap } from '../../domain/selection';
import { anchorRowsOf, type AnchorRow } from './anchor-diff';
import { parentNameOf, shownFeatureName } from './derived-values';
import { absentStateText } from './existence-label';
import { existenceStatusAt, featureSnapshotNear, type ExistenceStatus } from './existence-status';
import { originText } from './origin-text';
import type { GoverningAnchorSeries } from './contracts';
import { decideDisplay, targetFeatureIdOf } from './selection-display';
import type { PropertyPanelProps } from './PropertyPanel';

export function usePropertyReadModel<S>(props: Pick<PropertyPanelProps<S>,
  'store' | 'featureLookup' | 'anchorLookup' | 'calendar' | 'ownerLookup' |
  'resolveAreaKm2' | 'resolveLengthKm' | 'resolveOutline' | 'resolveOrigins'>) {
  const { store, featureLookup, anchorLookup, calendar } = props;
  // Raw selection inputs (教訓 5.10): each is read from the store's mirror of
  // U22's truth. The display judgment evaluates these raw values directly.
  const activeFeatureId = useStore(store, (s) => s.selection.activeFeature);
  const vertexIds = useStore(store, (s) => s.selection.vertexIds);
  const mode = useStore(store, (s) => s.mode);
  const currentTime = useStore(store, (s) => s.currentTime);
  const timelineMin = useStore(store, (s) => s.timelineMin);
  const timelineMax = useStore(store, (s) => s.timelineMax);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  // The committed domain root (F1). Subscribed here so the panel re-renders on a
  // committed-domain swap AND so the memos below can key on it — an edit swaps the
  // root but leaves the selection + the current time unchanged, and the production
  // lookups have a STABLE identity across that swap (教訓 5.5).
  const domain = useStore(store, (s) => s.domain);

  const ownerLookup = useMemo(
    () => props.ownerLookup ?? ownerLookupFromMap(new Map()),
    [props.ownerLookup],
  );

  const decision = useMemo(
    () => decideDisplay({ activeFeatureId, vertexIds, ownerLookup }),
    [activeFeatureId, vertexIds, ownerLookup],
  );

  const targetFeatureId = targetFeatureIdOf(decision);

  // Memoize the resolved feature by the target feature ID (教訓 5.2 / 5.12), with
  // `currentTime` AND `domain` as deps: the production FeatureLookup resolves
  // `featuresAt(getRoot(), getTime())` but its object identity is stable across both
  // a time move and a committed-domain swap, so without these deps the panel froze
  // at the selection-time snapshot (bughunt 第12波 #1 / A9 = BH1-01).
  const feature = useMemo(
    () => (targetFeatureId !== null ? featureLookup.featureAt(targetFeatureId) : null),
    [featureLookup, targetFeatureId, currentTime, domain],
  );

  // その地物の歴史の錨（自分の系列。記録の置き場は下位領域も自分の系列だけ＝技術方針 §6.15）。`domain` が
  // 依存配列に含まれるのは上と同じ理由（存続期間の編集は根を差し替えるが、選択も時刻も変更しない。教訓
  // 5.5）。
  const ownSeries = useMemo<AnchorSeries | null>(
    () => (targetFeatureId !== null ? anchorLookup.anchorSeriesOf(targetFeatureId) : null),
    [anchorLookup, targetFeatureId, domain],
  );

  // 保存の行き先の判定に使う系列と、その年の錨の規模（設計書 §C.6 / 裁定 §N-15）。ホストが
  // コールバックを設定していなければ自分の系列で代用し、規模は示さない（honest stub）。
  const governing = useMemo<GoverningAnchorSeries | null>(() => {
    if (targetFeatureId === null) return null;
    const resolved = anchorLookup.governingSeriesOf?.(targetFeatureId, currentTime) ?? null;
    if (resolved !== null) return resolved;
    if (ownSeries === null) return null;
    return { series: ownSeries, effectiveSize: null };
  }, [anchorLookup, targetFeatureId, currentTime, domain, ownSeries]);

  // 錨の一覧に出す系列。**キーは `governing` ではなく `governing.series`**（2026-09-07、増分 6 の
  // 実測で判明）。`governingSeriesOf(featureId, currentTime)` は **時刻を引数に取る**ので毎回新しい
  // オブジェクトを返す。オブジェクトをキーにすると、時刻を動かすだけで下の行の組み立てが走る。中の
  // `series` はドメインが差し替わったときだけ新しい参照になるので、そちらをキーにする。実測: 5 万錨を
  // 選んだまま 1 年送ると 1 フレームが 3ms → 31ms になっていた。
  const governingSeries = governing?.series ?? null;
  const displaySeries = useMemo<AnchorSeries | null>(
    () => governingSeries ?? ownSeries,
    [governingSeries, ownSeries],
  );
  // 存在する区間の索引（記録 1 式ごと。地図・一覧と同じ読み取り処理）。集約地物の存在は下位領域の歴史の錨で
  // 決まるため、キーは自分の系列ではなく `domain` とする（下位領域を終わらせただけでも見出しと「続く」の行が
  // 変わる）。地物を選んでいないあいだは参照しない（確定のたびに索引を作らない）。
  const hasTarget = targetFeatureId !== null;
  const existenceIndex = useMemo(
    () => (hasTarget ? anchorLookup.existenceIndex() : null),
    [anchorLookup, domain, hasTarget],
  );
  // **いま見ている年に、選んでいる地物がどういう状態か**（司令塔の決定 (12) / 設計適合
  // 指摘 5・GPT #5・バグ狩り 2-3）。終わらせた年（以後）に選択を保ったまま「○○年で
  // 終わっています」と読めるようにする。時刻レールの見出しも同じ 1 本から決める。
  const existence = useMemo<ExistenceStatus>(
    () => existenceStatusAt(existenceIndex, targetFeatureId, currentTime),
    [existenceIndex, targetFeatureId, currentTime],
  );
  /** 存在しない年に、理由を言う文（存在する年・状態が分からないときは null）。 */
  const absentState = useMemo(() => absentStateText(existence), [existence]);
  /** 居ない年に見出しへ出す名前（その年より前の最後の姿、無ければ最初の姿）。 */
  const absentName = useMemo<string | null>(() => {
    if (feature !== null) return null;
    const found = featureSnapshotNear(displaySeries, targetFeatureId, currentTime, calendar);
    return found === undefined ? null : shownFeatureName(found);
  }, [feature, displaySeries, targetFeatureId, currentTime, calendar]);

  const anchorRows = useMemo<readonly AnchorRow[]>(() => {
    if (displaySeries === null || targetFeatureId === null) return [];
    return anchorRowsOf(displaySeries.entries);
  }, [displaySeries, targetFeatureId]);

  // FR-20 / FR-35: the DERIVED area (km²). KEYED TO THE TARGET ID, NOT the resolved
  // `feature` OBJECT, so a structural edit that keeps the id still re-derives (教訓 5.3).
  const { resolveAreaKm2 } = props;
  const areaKm2 = useMemo<number | undefined>(() => {
    if (targetFeatureId === null || resolveAreaKm2 === undefined) return undefined;
    return resolveAreaKm2(targetFeatureId);
  }, [targetFeatureId, resolveAreaKm2]);

  // FR-19 must（G-1 / R1）: 線の長さ。面積とまったく同じ鍵（対象 id ＋ ホストの
  // 解決関数の参照）で memo する。
  //
  // **線のときだけ呼ぶ。** 面や点でも呼ぶと、長さの解決が毎回もう 1 回
  // `featuresAt`（O(履歴 × 錨)）を走らせる ―― 面積の側が「1 回だけ」を守っている
  // 意味が無くなる（`SidebarContent.test.tsx` の「featuresAt を 1 回だけ」が
  // これを固定している）。線かどうかは既に解決済みの `feature` から分かる。
  const { resolveLengthKm } = props;
  const isLine = feature !== null && feature.kind === FEATURE_KIND.Line;
  const lengthKm = useMemo<number | undefined>(() => {
    if (targetFeatureId === null || resolveLengthKm === undefined || !isLine) {
      return undefined;
    }
    return resolveLengthKm(targetFeatureId);
  }, [targetFeatureId, resolveLengthKm, isLine]);

  const { resolveOutline } = props;
  const outline = useMemo(
    () => (targetFeatureId === null ? undefined : resolveOutline?.(targetFeatureId)),
    [targetFeatureId, resolveOutline],
  );

  const { resolveOrigins } = props;
  const originLines = useMemo(
    () => (targetFeatureId === null ? [] : (resolveOrigins?.(targetFeatureId) ?? []).map(originText)),
    [targetFeatureId, resolveOrigins],
  );

  /**
   * 上位領域（親）の表示名（`docs/実装済み.md` の B27 / 設計書 §C.6）。**取得できないときと、
   * 上位領域を持たない点情報・線情報では `undefined`** にして行ごと表示しない。無い値を捏造しない
   * （honest absence）。
   */
  const parentName = useMemo<string | null | undefined>(() => {
    if (feature === null) return undefined;
    return parentNameOf(feature, featureLookup.featureAt);
  }, [feature, featureLookup, currentTime, domain]);

  /**
   * 錨表の差分の文が「親が変わった」を出すときの代替の参照先（バグ狩り #5）。錨の
   * スナップショットから取得できなかったときだけ、**親欄と同じ参照元**（根の live-lookup）で取得し
   * 直す。所属を変えた直後の新しい親は、移した地物の錨には含まれていないので「別の地物」と
   * 出ていた。
   */
  const resolveParentName = useCallback(
    (featureId: FeatureId): string | null => {
      const f = featureLookup.featureAt(featureId);
      return f === null ? null : shownFeatureName(f);
    },
    [featureLookup],
  );

  return {
    mode, currentTime, timelineMin, timelineMax, projectLoadNonce, domain,
    decision, targetFeatureId, feature, ownSeries, governing, displaySeries, existenceIndex,
    existence, absentState, absentName, anchorRows,
    areaKm2, lengthKm, outline, originLines, parentName, resolveParentName,
  };
}
