// 右クリックのメニューに出す、測量の線を消す項目。近くに線が 2 つ以上あれば、1 つに決めず、
// 大円の距離で見分けられるように並べる。
//
// 距離は整数の km に丸めるので、違う線でも同じ文になることがある。そのときだけ端点を付け、
// それも同じなら桁を増やす。端点まで同じなら、測った順を付ける。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { GeoParams } from '../../domain/geo/geo-params';
import { COMPASS, DATE_LINE_DEG, representativeLon } from '../../domain/survey/coords-format';
import { measureSurveyPair } from '../../domain/survey/measure';
import type { SurveyLine } from '../../domain/survey/survey-state';

import { SURVEY_STRINGS } from './strings';

/** 右クリックメニューの 1 項目（測量 1 回ぶん。消えるのは 2 本セット）。 */
export interface SurveyLineMenuItem {
  /** 消す測量の id（正距円筒の線と大円の線で共通）。 */
  readonly lineId: number;
  /** 項目の文字。 */
  readonly label: string;
}

/** 近い順の id から項目を作る。もう無い線は飛ばす。 */
export function surveyLineMenuItems(
  lines: readonly SurveyLine[],
  lineIds: readonly number[],
  geoParams: GeoParams,
): SurveyLineMenuItem[] {
  const found: SurveyLine[] = [];
  for (const id of lineIds) {
    const line = lines.find((l) => l.id === id);
    if (line !== undefined && !found.includes(line)) found.push(line);
  }
  if (found.length === 1) {
    return [{ lineId: found[0]!.id, label: SURVEY_STRINGS.removeThisLine }];
  }
  const kmLabels = found.map((line) =>
    formatMenuKm(measureSurveyPair(line.start, line.end, geoParams).greatCircleKm),
  );
  const items = found.map((line, i) => ({
    lineId: line.id,
    label: SURVEY_STRINGS.removeLineOfKm(kmLabels[i]!),
  }));
  // 文が同じになった候補の組ごとに、端点を添えて言い分ける。
  const groups = new Map<string, number[]>();
  items.forEach((item, i) => {
    const group = groups.get(item.label);
    if (group === undefined) groups.set(item.label, [i]);
    else group.push(i);
  });
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ends = distinctEnds(members.map((i) => found[i]!));
    members.forEach((i, k) => {
      const line = found[i]!;
      const order = lines.indexOf(line) + 1;
      const text = ends.distinct ? ends.texts[k]! : SURVEY_STRINGS.endsWithOrder(ends.texts[k]!, order);
      items[i] = { lineId: line.id, label: SURVEY_STRINGS.removeLineOfKmWithEnds(kmLabels[i]!, text) };
    });
  }
  return items;
}

/** 端点の小数の桁。1 桁で言い分けられなければ増やす（最後は読み取りの十進と同じ 6 桁）。 */
const END_DIGITS = [1, 2, 4, 6] as const;

/** 端点の文。見分けられるいちばん少ない桁にする。6 桁でも同じなら `distinct: false`。 */
function distinctEnds(lines: readonly SurveyLine[]): { texts: string[]; distinct: boolean } {
  let texts: string[] = [];
  for (const digits of END_DIGITS) {
    texts = lines.map(
      (line) => `${formatEnd(line.start, digits)} → ${formatEnd(line.end, digits)}`,
    );
    if (new Set(texts).size === texts.length) return { texts, distinct: true };
  }
  return { texts, distinct: false };
}

/** 端点 1 つの文。例: 「北緯 10.0° 東経 20.0°」。 */
function formatEnd(point: WorldCoordinate, digits: number): string {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return SURVEY_STRINGS.noValue;
  const latWord = point.lat < 0 ? COMPASS.south : COMPASS.north;
  const lat = `${latWord} ${Math.abs(point.lat).toFixed(digits)}°`;
  const norm = representativeLon(point.lon);
  const magnitude = Math.abs(norm).toFixed(digits);
  // 日付変更線ちょうどには、東経も西経も付けない。
  const lon =
    magnitude === DATE_LINE_DEG.toFixed(digits)
      ? `${magnitude}°`
      : `${norm < 0 ? COMPASS.west : COMPASS.east} ${magnitude}°`;
  return `${lat} ${lon}`;
}

/** メニューの項目に書く距離（整数の km、3 桁区切り。例「1,234km」）。 */
export function formatMenuKm(km: number): string {
  if (!Number.isFinite(km)) return SURVEY_STRINGS.noValue;
  return `${Math.round(km).toLocaleString('ja-JP')}${SURVEY_STRINGS.unitKm}`;
}
