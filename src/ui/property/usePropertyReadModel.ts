// 右サイドバーに出すものを、選択と見ている年から決める。
import { useCallback, useMemo } from 'react';
import { useStore } from 'zustand';
import type { AnchorSeries } from '../../domain/anchor-series';
import { FEATURE_KIND } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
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
  const activeFeatureId = useStore(store, (s) => s.selection.activeFeature);
  const vertexIds = useStore(store, (s) => s.selection.vertexIds);
  const mode = useStore(store, (s) => s.mode);
  const currentTime = useStore(store, (s) => s.currentTime);
  const timelineMin = useStore(store, (s) => s.timelineMin);
  const timelineMax = useStore(store, (s) => s.timelineMax);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  // 確定した記録が替わったときに描き直すために購読する。編集では選択も年も変わらず、
  // 引く関数の参照も変わらないので、下の `useMemo` の依存にも入れる。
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

  // `currentTime` と `domain` も依存に入れる。引く関数の参照は、年を動かしても記録が替わっても
  // 同じなので、入れないと、選んだときの姿のままになる。
  const feature = useMemo(
    () => (targetFeatureId !== null ? featureLookup.featureAt(targetFeatureId) : null),
    [featureLookup, targetFeatureId, currentTime, domain],
  );

  // その地物の系列。`domain` を依存に入れる理由は、上と同じ。
  const ownSeries = useMemo<AnchorSeries | null>(
    () => (targetFeatureId !== null ? anchorLookup.anchorSeriesOf(targetFeatureId) : null),
    [anchorLookup, targetFeatureId, domain],
  );

  // 保存がどう効くかを決める系列と、その年の歴史の錨の大きさ。呼び出し元が渡していなければ、自分の
  // 系列を使い、大きさは示さない。
  const governing = useMemo<GoverningAnchorSeries | null>(() => {
    if (targetFeatureId === null) return null;
    const resolved = anchorLookup.governingSeriesOf?.(targetFeatureId, currentTime) ?? null;
    if (resolved !== null) return resolved;
    if (ownSeries === null) return null;
    return { series: ownSeries, effectiveSize: null };
  }, [anchorLookup, targetFeatureId, currentTime, domain, ownSeries]);

  // 一覧に出す系列。依存には `governing` でなく `governing.series` を入れる。`governing` は年を
  // 動かすたびに新しいオブジェクトになるので、入れると一覧の行を毎回組み立て直し、5 万本では遅い。
  const governingSeries = governing?.series ?? null;
  const displaySeries = useMemo<AnchorSeries | null>(
    () => governingSeries ?? ownSeries,
    [governingSeries, ownSeries],
  );
  // 地物が存在する期間の索引。集約地物が存在するかは下位領域の歴史の錨で決まるので、依存は自分の
  // 系列でなく `domain`。地物を選んでいない間は、索引を作らない。
  const hasTarget = targetFeatureId !== null;
  const existenceIndex = useMemo(
    () => (hasTarget ? anchorLookup.existenceIndex() : null),
    [anchorLookup, domain, hasTarget],
  );
  // 選んでいる地物が、見ている年にどういう状態か。時間軸の見出しと同じ関数で決める。
  const existence = useMemo<ExistenceStatus>(
    () => existenceStatusAt(existenceIndex, targetFeatureId, currentTime),
    [existenceIndex, targetFeatureId, currentTime],
  );
  /** 存在しない年に、理由を言う文（存在する年・状態が分からないときは null）。 */
  const absentState = useMemo(() => absentStateText(existence), [existence]);
  /** 存在しない年に見出しへ出す名前。その年より古い最後の名前、無ければ最初の名前。 */
  const absentName = useMemo<string | null>(() => {
    if (feature !== null) return null;
    const found = featureSnapshotNear(displaySeries, targetFeatureId, currentTime, calendar);
    return found === undefined ? null : shownFeatureName(found);
  }, [feature, displaySeries, targetFeatureId, currentTime, calendar]);

  const anchorRows = useMemo<readonly AnchorRow[]>(() => {
    if (displaySeries === null || targetFeatureId === null) return [];
    return anchorRowsOf(displaySeries.entries);
  }, [displaySeries, targetFeatureId]);

  // 面積（km²）。id で引く。形を変えても地物の id は同じなので、記録が替わるたびに求め直す。
  const { resolveAreaKm2 } = props;
  const areaKm2 = useMemo<number | undefined>(() => {
    if (targetFeatureId === null || resolveAreaKm2 === undefined) return undefined;
    return resolveAreaKm2(targetFeatureId);
  }, [targetFeatureId, resolveAreaKm2]);

  // 線の長さ。線情報のときだけ求める。面情報や点情報でも呼ぶと、その年の地物の一覧をもう
  // 一度作ることになる。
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

  /** 上位領域の名前。引けないときと、点情報・線情報では `undefined` で、行を出さない。 */
  const parentName = useMemo<string | null | undefined>(() => {
    if (feature === null) return undefined;
    return parentNameOf(feature, featureLookup.featureAt);
  }, [feature, featureLookup, currentTime, domain]);

  /**
   * 一覧の差分の文で、歴史の錨の写しから上位領域の名前を引けないとき、その錨の時点を指定して記録から引く。所属を変えた直後は、
   * 写しに新しい上位領域が入っていない。
   */
  const resolveParentName = useCallback(
    (featureId: FeatureId, at: TimePoint): string | null => {
      const f = featureLookup.featureAtTime === undefined
        ? featureLookup.featureAt(featureId)
        : featureLookup.featureAtTime(featureId, at);
      return f === null ? null : shownFeatureName(f);
    },
    // 親だけの改名でも、子の錨の差分文の覚えを更新する。
    [featureLookup, domain],
  );

  return {
    mode, currentTime, timelineMin, timelineMax, projectLoadNonce, domain,
    decision, targetFeatureId, feature, ownSeries, governing, displaySeries, existenceIndex,
    existence, absentState, absentName, anchorRows,
    areaKm2, lengthKm, outline, originLines, parentName, resolveParentName,
  };
}
