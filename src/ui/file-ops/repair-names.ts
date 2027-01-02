// 修復の画面で、地物を名前で呼ぶための表を作る。
//
// 検査の報告は、種類によって、名前の欄に ID を入れてくる。そのため、読み込んだプロジェクトから、
// 地物ごとの名前・種類・最初に現れた年を集める。持ち主の居ない歴史は、中の地物の名前で呼ぶ。
//
// 名前は {@link latestRecordedNames}（一番新しい年の名前）から、文は
// `src/ui/conflict/participant-name.ts` から取る。

import { latestRecordedNames } from '../../domain/editing/containing-history';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import { UNKNOWN_KIND_WORD, UNNAMED_KIND_WORD, featureCallName } from '../conflict/participant-name';

/** 1 つの地物について、呼び名を作るのに要るもの。 */
export interface RepairTargetInfo {
  /** 名前。空・ID と同じ（＝実質名前が無い）なら null。 */
  readonly name: string | null;
  /** 呼び名に添える語（地物・線・点。分からなければ「地物」）。 */
  readonly kindLabel: string;
  /** 最初に現れた時刻。どの年にも居なければ null。 */
  readonly createdAt: TimePoint | null;
}

/** 修復の画面の呼び名の表（{@link buildRepairNamer} が作る）。 */
export interface RepairNamer {
  /** 地物 1 つの素性。プロジェクトのどこにも居なければ名前も年も無い。 */
  readonly featureInfo: (id: FeatureId) => RepairTargetInfo;
  /**
   * その地物の歴史に入っている、持ち主以外の地物（現れた順）。歴史が無ければ null。持ち主のいない
   * 歴史を、含まれる地物の名前で呼ぶために使う。
   */
  readonly historyMembers: (ownerId: FeatureId) => readonly FeatureId[] | null;
}

interface Gathered {
  kindLabel: string;
  createdAt: TimePoint;
}

/** 読み込んだプロジェクトから、修復ダイアログで使う呼び名の参照先を作る（純粋）。 */
export function buildRepairNamer(project: DomainProject): RepairNamer {
  const calendar = getCalendar(project.settings.calendarId);
  // ここで集めるのは、種類・作成年・持ち主以外の地物だけ。
  const names = latestRecordedNames(project.histories, calendar);
  const byId = new Map<FeatureId, Gathered>();
  const membersByOwner = new Map<FeatureId, FeatureId[]>();
  for (const history of project.histories) {
    let members = membersByOwner.get(history.featureId);
    const recordMembers = members === undefined;
    if (members === undefined) members = [];
    for (const entry of history.series.entries) {
      for (const feature of entry.anchor.snapshot.features) {
        const kindLabel = UNNAMED_KIND_WORD[feature.kind] ?? UNKNOWN_KIND_WORD;
        const seen = byId.get(feature.id);
        if (seen === undefined) {
          byId.set(feature.id, { kindLabel, createdAt: entry.start });
        } else if (compare(entry.start, seen.createdAt, calendar) < 0) {
          seen.createdAt = entry.start;
        }
        if (recordMembers && feature.id !== history.featureId && !members.includes(feature.id)) {
          members.push(feature.id);
        }
      }
    }
    if (recordMembers) membersByOwner.set(history.featureId, members);
  }
  return {
    featureInfo: (id) => {
      const found = byId.get(id);
      if (found === undefined) {
        return { name: null, kindLabel: UNKNOWN_KIND_WORD, createdAt: null };
      }
      return { name: names.get(id) ?? null, kindLabel: found.kindLabel, createdAt: found.createdAt };
    },
    historyMembers: (ownerId) => membersByOwner.get(ownerId) ?? null,
  };
}

/**
 * 地物の呼び名。名前が無ければ「名前のない地物（1500年に作成）」。`withDate` なら、名前があっても
 * 作成年を添える（同じ名前を見分けるため）。
 */
export function repairTargetLabel(info: RepairTargetInfo, withDate = false): string {
  return featureCallName(
    info.name,
    info.kindLabel,
    info.createdAt === null ? undefined : formatTimePoint(info.createdAt),
    withDate,
  );
}
