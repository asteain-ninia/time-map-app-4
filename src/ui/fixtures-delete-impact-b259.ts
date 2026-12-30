// B259: App と実機の確認で使う、実際の存続期間編集・全年削除で作るテストデータ。実機の Node 側では
// 中核の確定処理を使い、App の検査では画面側の命令を渡す。
import { changeStart, resolveAt } from '../domain/anchor-series';
import { endHereAt } from '../domain/affiliation/dissolved-direct-domain';
import { editFeatureInterval } from '../domain/affiliation/interval-edit';
import { deleteFeatureFromHistories } from '../domain/deletion/bundle';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/serialize';
import { timePointYear as Y } from '../domain/time/time-point';

const withName = <F extends Feature>(feature: F, name: string): F =>
  ({ ...feature, attributes: { ...feature.attributes, name } });

const rootOf = (histories: DomainProject['histories']): DomainProject =>
  ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });

function endAt(root: DomainProject, id: string, at: number): DomainProject {
  const target = root.histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(target.series, Y(at), CAL);
  if (r.kind !== 'present') throw new Error('endAt absent');
  const edited = editFeatureInterval(root.histories, fid(id), (series) =>
    endHereAt(root.histories, series, fid(id), r.entry.anchor.id, Y(at), CAL), CAL);
  if (!edited.ok) throw new Error(JSON.stringify(edited.reason));
  return { ...root, histories: edited.histories };
}

function shiftStart(root: DomainProject, id: string, from: number, to: number): DomainProject {
  const target = root.histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(target.series, Y(from), CAL);
  if (r.kind !== 'present') throw new Error('shiftStart absent');
  const edited = editFeatureInterval(root.histories, fid(id), (series) =>
    changeStart(series, r.entry.anchor.id, Y(to), CAL), CAL);
  if (!edited.ok) throw new Error(JSON.stringify(edited.reason));
  return { ...root, histories: edited.histories };
}

function deleteAll(root: DomainProject, id: string): DomainProject {
  const deleted = deleteFeatureFromHistories(root.histories, fid(id), CAL);
  if (deleted === null) throw new Error('delete absent');
  return { ...root, histories: deleted.histories };
}

export interface FixtureEdits {
  readonly endAt: typeof endAt;
  readonly shiftStart: typeof shiftStart;
  readonly deleteAll: typeof deleteAll;
}
const domainEdits: FixtureEdits = { endAt, shiftStart, deleteAll };

/** P は 1200 年までは末端、その後 c の親。P を終わらせてから c の所属錨を動かす。 */
export function caseOne(newStart: number, edits: FixtureEdits = domainEdits): { initial: DomainProject; result: DomainProject } {
  const p = leafTile('P', 0, 0, 10, 10);
  const c = leafTile('c', 0, 0, 10, 10, 'P');
  const start = rootOf([
    history('P', [
      { year: 1000, features: [withName(p.feature, '国P')], vertices: p.vertices },
      { year: 1200, features: [withName(aggregate('P'), '国P')], vertices: [] },
    ]),
    history('c', [{ year: 1200, features: [withName(c.feature, '州c')], vertices: c.vertices }]),
  ]);
  const ended = edits.endAt(start, 'P', 1400);
  const shifted = edits.shiftStart(ended, 'c', 1200, newStart);
  return { initial: start, result: shifted };
}

/** Q は1400年からUの下、州aを終えた後に州bを全年削除。Uには他に州rがいる。 */
export function caseTwo(edits: FixtureEdits = domainEdits): { initial: DomainProject; result: DomainProject } {
  const a = leafTile('a', 0, 0, 10, 10, 'Q');
  const b = leafTile('b', 10, 0, 10, 10, 'Q', [a]);
  const r = leafTile('r', 20, 0, 10, 10, 'U', [b]);
  const start = rootOf([
    history('U', [
      { year: 1000, features: [withName(aggregate('U'), '連合U')], vertices: [] },
      { year: 1400, features: [withName(aggregate('U'), '連合U')], vertices: [] },
    ]),
    history('Q', [
      { year: 1000, features: [withName(aggregate('Q'), '国Q')], vertices: [] },
      { year: 1400, features: [withName(aggregate('Q', 'U'), '国Q')], vertices: [] },
    ]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('r', [{ year: 1000, features: [withName(r.feature, '州r')], vertices: r.vertices }]),
  ]);
  const ended = edits.endAt(start, 'a', 1400);
  const dropped = edits.deleteAll(ended, 'b');
  return { initial: start, result: dropped };
}
