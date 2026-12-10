// 吸着の書き置き（B213。所有者の答え 2026-11-22、案 A）。
//
// 利用者が頂点 `from` を頂点 `to` へ吸着して確定すると、その年に `from` を引いていた記録は全部 `to` を引くように
// 付け替わる。後の年に吸着先が吸着し直されたとき、前の年に吸着した地物も一緒に付け替え先を引く（2026-11-08 の
// 裁定）。後からその地物を足した場合も同じ記録にするには、「この年に `from` を `to` へ吸着した」ことを知る
// 必要がある。以前は記録の形（前の錨に居た頂点が消え、同じ隣に別の頂点が入った）から推し量っていたが、同じ形が
// 描き直しや頂点の削除からも生まれ、面地物を描いた順番で結果が変わった。そこで吸着の確定がこの書き置きを残し、
// 後追い（`editing/apply-proposal.ts` の `vertexTracksAfter`）はこれだけを読む。重なりの競合解決で削った面情報の
// 角を同じ座標の相手の角に揃えたときも、吸着と同じ扱いなので残す（`applyWeldSnap`）。
//
// 置き場はプロジェクトの欄（`DomainProject.snapMarks`）である。吸着の付け替えはその年の全部の記録に及ぶので、
// どの錨にも属さない。錨や履歴は多くの確定が中身から組み直すので、そこに置くと黙って落ちる。プロジェクトは
// 確定が `{ ...root, histories }` で引き継ぎ、取り消しはプロジェクトを丸ごと戻すので、一緒に戻る。
//
// 書き置きは、指す頂点が後で消えても残す（その年に `to` を引く記録が無ければ、読む側は何もしない）。消すと、
// 後で地物の存続期間を延ばして `to` をその年に引くようになったときに、前の年に吸着した地物を後から足した場合と
// 先に足した場合とで記録が違う。書き置きの id は採番で避ける（`promotion/materialize-over-time.ts` の
// `collectRawIds`）ので、別の頂点に同じ id が付いて書き置きが取り違えることはない。

import type { Calendar } from './time/calendar';
import { compare as compareTime } from './time/normalized';
import type { TimePoint } from './time/time-point';
import type { VertexId } from './ids';

/** `at` の年に、頂点 `from` を頂点 `to` へ吸着した。 */
export interface SnapMark {
  readonly at: TimePoint;
  readonly from: VertexId;
  readonly to: VertexId;
}

/** 2 つの書き置きが同じか（同じ年に、同じ頂点を同じ頂点へ）。列に同じ書き置きを 2 つ置かないための判定。純粋。 */
export function sameSnapMark(a: SnapMark, b: SnapMark, calendar: Calendar): boolean {
  return a.from === b.from && a.to === b.to && compareTime(a.at, b.at, calendar) === 0;
}

/**
 * 書き置きの列に 1 つ足す（年の昇順。同じ年は足した順＝確定の順で、同じ年の d→e・e→f が順に読める）。
 * 同じ書き置き（{@link sameSnapMark}）がもうあれば足さない。純粋。
 */
export function appendSnapMark(
  marks: readonly SnapMark[] | undefined,
  mark: SnapMark,
  calendar: Calendar,
): readonly SnapMark[] {
  const list = marks ?? [];
  if (list.some((m) => sameSnapMark(m, mark, calendar))) return list;
  let i = list.length;
  while (i > 0 && compareTime(list[i - 1]!.at, mark.at, calendar) > 0) i -= 1;
  return [...list.slice(0, i), mark, ...list.slice(i)];
}
