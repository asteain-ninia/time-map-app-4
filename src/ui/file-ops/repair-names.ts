// UI layer (増分 8D の手直し / N-22・設計書 §H.1): 修復ダイアログが対象の地物を **名前で** 呼ぶ
// ための下ごしらえ。
//
// 整合検査の報告（U14 の `Inconsistency`）は地物の ID と「名前の欄」しか持たず、時間の矛盾・
// 孤立した歴史・重複した歴史の 3 種類は名前の欄に ID を入れてくる。そのため修復ダイアログは
// 名前のある地物まで「名前のない地物 1 件」と書いていた（事実と違う。しかもそれは歴史を捨てる
// 行だった）。ここでは **読み込んだプロジェクトそのもの** から、地物ごとに
//   - いちばん新しい名前（空・ID と同じなら「名前が無い」）
//   - 種類（面・線・点）
//   - 最初に現れた時刻（設計書 §H.1 の「名前のない面（1500年に作成）」の年）
// を引けるようにする。孤立した歴史は持ち主が **どの年にも居ない** のが定義なので、中に入っている
// 地物の名前で「どの歴史か」を言えるようにする。
//
// 純粋（React なし）。プロジェクトを 1 回なめて表を作るだけで、元の値は変えない。
//
// **名前の引き方は `domain/editing/containing-history.ts` の `latestRecordedNames` の 1 本**
// （名前のある記録のうち最も新しいもの。断りの文・読み込み検査の報告行と同じ名前で呼ぶ）。
// 種類の語と「名前のない面（…年に作成）」の文は `src/ui/conflict/participant-name.ts` から引く
// （`docs/実装済み.md` の B83）。ここに残るのは、種類・作成年・持ち主以外の地物を集める部分だけである。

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
  /** 種類の呼び名（面・線・点。分からなければ「地物」）。 */
  readonly kindLabel: string;
  /** 最初に現れた時刻。どの年にも居なければ null。 */
  readonly createdAt: TimePoint | null;
}

/** 修復ダイアログの呼び名の引き先（{@link buildRepairNamer} が作る）。 */
export interface RepairNamer {
  /** 地物 1 つの素性。プロジェクトのどこにも居なければ名前も年も無い。 */
  readonly featureInfo: (id: FeatureId) => RepairTargetInfo;
  /**
   * その地物を持ち主とする歴史に入っている、**持ち主以外の** 地物（現れた順）。歴史が無ければ
   * null。孤立した歴史（持ち主がどの年にも居ない）を、中身の名前で呼ぶために使う。
   */
  readonly historyMembers: (ownerId: FeatureId) => readonly FeatureId[] | null;
}

interface Gathered {
  kindLabel: string;
  createdAt: TimePoint;
}

/** 読み込んだプロジェクトから、修復ダイアログの呼び名の引き先を作る（純粋）。 */
export function buildRepairNamer(project: DomainProject): RepairNamer {
  const calendar = getCalendar(project.settings.calendarId);
  // 名前は記録から取得する規則に統一する（名前のある記録のうち最も新しいもの。拒否の文言や読み込み
  // 検査の報告行と同じ名前を使用する）。ここで集めるのは種類・作成年・持ち主以外の地物だけ。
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
 * 地物 1 つの呼び名（設計書 §H.1）。名前があれば名前、無ければ「名前のない面（1500年に作成）」。
 * `withDate` なら名前があっても作成時刻を添える（同じ名前の地物を見分けるため）。
 */
export function repairTargetLabel(info: RepairTargetInfo, withDate = false): string {
  return featureCallName(
    info.name,
    info.kindLabel,
    info.createdAt === null ? undefined : formatTimePoint(info.createdAt),
    withDate,
  );
}
