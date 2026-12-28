// B465: 選択だけの対応。形の引き継ぎには渡さない。プロジェクトの根と持ち主ごとに覚える。
import { effectiveEnd } from '../domain/anchor-series';
import { referencedVertexIds, type Feature } from '../domain/feature';
import type { FeatureId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/serialize';
import type { SnapMark } from '../domain/snap-mark';
import { getCalendar } from '../domain/time/calendar';
import { normalize, type Normalized } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { featureByIdAt, liveExistenceIndex } from './live-lookup';
import { existenceIntervals } from '../domain/hierarchy/existence';

import { buildBoundaryTable, component, connect, link, type BoundaryTable, type Links } from './selection-boundary-table';

const NO_IDS: ReadonlySet<VertexId> = new Set();
const citations = new WeakMap<Feature, ReadonlySet<VertexId>>();
export function citedVertices(feature: Feature | undefined): ReadonlySet<VertexId> {
  if (feature === undefined) return NO_IDS;
  let held = citations.get(feature);
  if (held === undefined) {
    held = new Set(referencedVertexIds(feature));
    citations.set(feature, held);
  }
  return held;
}

interface TimedMark extends SnapMark {
  readonly day: Normalized;
  readonly order: number;
}
function addIndexed<K,V>(map: Map<K,V[]>, key: K, value: V): void {
  const held = map.get(key);
  if (held === undefined) map.set(key,[value]);
  else held.push(value);
}

/** 根が不変である間だけ覚える。取り消し・読み込み・暦変更は別の根を引く。 */
export function createOwnerSelectionCorrespondence(root: DomainProject, owner: FeatureId) {
  const calendar = getCalendar(root.settings.calendarId);
  const ownerRenames = (root.selectionRenames ?? []).filter(m=>m.ownerFeatureId===owner);
  const ordered = [...(root.snapMarks ?? []), ...ownerRenames.map(m=>({...m,trackedBefore:null}))]
    .map((mark,order)=>({...mark,day:normalize(mark.at,calendar),order}));
  // 既存の規則と同じく、持ち主の列を加えた場合だけ時刻順に揃える。同じ日の順は元の列の順。
  if(ownerRenames.length>0)ordered.sort((a,b)=>a.day-b.day || a.order-b.order);
  const marks: TimedMark[] = ordered.map((mark,order)=>({...mark,order}));
  // 未限定の呼び名だけの変更。旧来の両端の規則でも使う。
  const aliases: Links = new Map();
  const related: Links = new Map();
  const byDay = new Map<Normalized,TimedMark[]>();
  const byFrom = new Map<VertexId,TimedMark[]>();
  const byTo = new Map<VertexId,TimedMark[]>();
  for (const mark of marks) {
    if (mark.trackedBefore !== null && mark.trackedBefore !== undefined) continue;
    if (mark.trackedBefore === null) connect(aliases,mark.from,mark.to);
    connect(related,mark.from,mark.to);
    addIndexed(byDay,mark.day,mark);
    addIndexed(byFrom,mark.from,mark);
    addIndexed(byTo,mark.to,mark);
  }
  const aliasMemo = new Map<VertexId,ReadonlySet<VertexId>>();
  function aliasOf(id: VertexId): ReadonlySet<VertexId> {
    let result = aliasMemo.get(id);
    if (result === undefined) {
      result = component(aliases,id);
      for (const same of result) aliasMemo.set(same,result);
    }
    return result;
  }
  const detached = new Set<VertexId>();
  for (const mark of ownerRenames) if(!detached.has(mark.from))
    for (const id of component(related,mark.from)) detached.add(id);
  const earlierBySource = new Map<VertexId,typeof ownerRenames>();
  for (const mark of ownerRenames) addIndexed(earlierBySource, mark.from, mark);

  const tables = new Map<Normalized,BoundaryTable>();
  const timeByDay = new Map<Normalized,TimePoint>();
  const positionByDay = new Map<Normalized,number>();
  const citedByDay = new Map<Normalized,ReadonlySet<VertexId>>();
  let days: readonly Normalized[] | undefined;
  function boundaries(): readonly Normalized[] {
    if (days !== undefined) return days;
    function add(time: TimePoint | null): void {
      if(time!==null)timeByDay.set(normalize(time,calendar),time);
    }
    // ほかの地物の歴史の錨に持ち主の記録がある形でも、実際にその地物を載せる錨だけを読む。
    for (const history of root.histories) {
      const entries = history.series.entries;
      for (const [i,entry] of entries.entries()) {
        if (!entry.anchor.snapshot.features.some(f=>f.id===owner)) continue;
        add(entry.start); add(effectiveEnd(entries,i,calendar));
      }
    }
    // 直轄領など、親の存在のために錨とは別の時点で消える形も途中で推測を止める。
    for (const span of existenceIntervals(liveExistenceIndex(root,calendar),owner)) {
      add(span.start); add(span.end);
    }
    days=[...timeByDay.keys()].sort((a,b)=>a-b);
    for(const [i,day] of days.entries())positionByDay.set(day,i);
    return days;
  }

  function citationsAt(day: Normalized): ReadonlySet<VertexId> {
    let held=citedByDay.get(day);
    if(held===undefined){
      held=citedVertices(featureByIdAt(root,timeByDay.get(day)!,owner));
      citedByDay.set(day,held);
    }
    return held;
  }

  // 後年の吸着のキーが古い名のままのとき、共有解除の境から現在の境の直前まで、既に証明した表を逆の
  // 推測なしにつなぐ。先に必要な表は古い順に作るため再帰の深さは増えない。
  let builtPrefix=0;
  function ensureBefore(day:Normalized):void{
    const list=boundaries(),end=positionByDay.get(day)!;
    while(builtPrefix<end){
      const earlier=list[builtPrefix]!;
      if(!tables.has(earlier))atBoundary(earlier);
      builtPrefix++;
    }
  }
  function step(table:BoundaryTable,id:VertexId,forward:boolean):VertexId|undefined{
    const before=forward?table.before:table.after,after=forward?table.after:table.before;
    if(!before.has(id)||table.uncertain.has(id))return undefined;
    return after.has(id)?id:(forward?table.forward:table.backward).get(id);
  }
  function earlierCorner(rename:typeof ownerRenames[number],day:Normalized):VertexId|undefined{
    const earlier=normalize(rename.at,calendar);
    if(earlier>=day || !positionByDay.has(earlier))return undefined;
    ensureBefore(day);
    // 解除の印そのものを含む境の鎖が確定していることが出発条件。
    let current=tables.get(earlier)?.forward.get(rename.from);
    if(current===undefined)return undefined;
    const list=boundaries(),end=positionByDay.get(day)!;
    for(let i=positionByDay.get(earlier)!+1;i<end;i++){
      current=step(tables.get(list[i]!)!,current,true);
      if(current===undefined)return undefined;
    }
    return current;
  }

  function atBoundary(day: Normalized): BoundaryTable {
    const cached = tables.get(day);
    if (cached !== undefined) return cached;
    // 実際の記録と存在の境をすべて集めたので、直前の境の断面がこの境の直前の姿。
    // 1日前を再計算せず、同じ断面を両隣の表で共有する。
    const previous=boundaries()[positionByDay.get(day)!-1];
    const before = previous===undefined?NO_IDS:citationsAt(previous);
    const after = citationsAt(day);
    const directed: Links = new Map();
    for (const mark of byDay.get(day) ?? []) {
      link(directed,mark.from,mark.to);
      if (mark.trackedBefore !== undefined || before.has(mark.from) || !after.has(mark.to)) continue;
      // 先に後年の吸着、後から古い年の共有解除: 吸着の鍵だけが解除前の番号。
      // その持ち主が実際に引く解除後の番号が1つだけで、境で消えたときに限り接続する。
      const sources = new Set<VertexId>();
      let unresolved = false;
      for (const rename of earlierBySource.get(mark.from) ?? []) {
        if (normalize(rename.at,calendar) >= day) continue;
        const source = earlierCorner(rename,day);
        if (source === undefined) unresolved = true;
        else if (before.has(source)) sources.add(source);
      }
      if (!unresolved && sources.size === 1) {
        const source=[...sources][0]!;
        if (!after.has(source)) link(directed,source,mark.from);
      }
    }
    // 開始を移した錨など、境と書き置きの時刻が合わない場合はここで推測しない。
    // 確実な列を作れなければ両端の別名照合へ戻す。
    const table=buildBoundaryTable(before,after,directed);
    tables.set(day,table);
    return table;
  }

  // 同じ番号が境の両側にあっても、ほかの角の出入りが説明できなければ、その番号が元の角へ
  // 戻ったのかを証明できない。実際の引用と明示された対応だけで見る。
  function unexplained(day:Normalized):boolean{
    const table=atBoundary(day);
    for(const id of table.before)if(!table.after.has(id)&&!table.forward.has(id))return true;
    for(const id of table.after)if(!table.before.has(id)&&!table.backward.has(id))return true;
    return false;
  }

  let lastTravel: {
    readonly from: Normalized; readonly to: Normalized; readonly between: readonly Normalized[];
  } | undefined;
  function across(id: VertexId, from: Normalized, to: Normalized): VertexId | undefined {
    if (!detached.has(id) || from===to) return undefined;
    const forward=from<to;
    if(lastTravel?.from!==from || lastTravel.to!==to){
      const between=boundaries().filter(day=>Math.min(from,to)<day && day<=Math.max(from,to));
      if(!forward)between.reverse();
      lastTravel={from,to,between};
    }
    let current=id;
    let changed=false;
    for (const day of lastTravel.between) {
      const table=atBoundary(day);
      const target=step(table,current,forward);
      if (target===undefined) return undefined; // 途中の推測を後ろへ渡さない。
      changed||=target!==current;
      current=target;
    }
    return changed?current:undefined;
  }

  let lastProof: { readonly low: Normalized; readonly high: Normalized; readonly ok: boolean } | undefined;
  /** 移動の区間を、対応の証明に使ってよいか。向きによらず同じ区間は同じ答えになる。 */
  function provable(from:Normalized,to:Normalized):boolean{
    const low=from<=to?from:to,high=from<=to?to:from;
    if(lastProof?.low!==low || lastProof.high!==high){
      const list=boundaries();
      // 錨が消えて境に載らなくなった共有解除の書き置きは、黙って無視しない。
      const lost=ownerRenames.some(m=>{const day=normalize(m.at,calendar);return low<day && day<=high && !positionByDay.has(day);});
      // 説明の付かない番号の出入りがある境も、途中の同一性を断定しない。
      lastProof={low,high,ok:!lost && !list.some(day=>low<day && day<=high && unexplained(day))};
    }
    return lastProof.ok;
  }

  /** これまでの両端だけの規則。参照集合と書き置きの並び・逆引きは毎回作らない。
   * 途中の1対1が証明できない場合は、途中までの答えでなく元の番号からここを引く。 */
  function endpoints(id: VertexId, from: Normalized, to: Normalized,
    before: ReadonlySet<VertexId>, after: ReadonlySet<VertexId>): VertexId | undefined {
    const forward=from<=to, low=Math.min(from,to), high=Math.max(from,to);
    let order=forward?-1:marks.length;
    let current=id;
    for (;;) {
      const list=(forward?byFrom:byTo).get(current);
      if (list===undefined) break;
      let found: TimedMark | undefined;
      if(forward) {
        found=list.find(m=>m.order>order && low<m.day && m.day<=high && !before.has(m.to));
      } else {
        for(let i=list.length-1;i>=0;i--){
          const m=list[i]!;
          if(m.order<order && low<m.day && m.day<=high && !before.has(m.from) &&
             (m.trackedBefore===null || after.has(m.from))){found=m;break;}
        }
      }
      if(found===undefined) break;
      current=forward?found.to:found.from; order=found.order;
    }
    if(current!==id && after.has(current)) return current;
    const candidates=[...aliasOf(id)].filter(other=>other!==id && after.has(other) && !before.has(other));
    return candidates.length===1?candidates[0]:undefined;
  }
  let lastEndpoints:{
    fromTime:TimePoint;toTime:TimePoint;from:Normalized;to:Normalized;
    before:ReadonlySet<VertexId>;after:ReadonlySet<VertexId>;
  }|undefined;
  function endpointSets(fromTime:TimePoint,toTime:TimePoint){
    if(lastEndpoints?.fromTime!==fromTime || lastEndpoints.toTime!==toTime){
      lastEndpoints={
        fromTime,toTime,from:normalize(fromTime,calendar),to:normalize(toTime,calendar),
        before:citedVertices(featureByIdAt(root,fromTime,owner)),
        after:citedVertices(featureByIdAt(root,toTime,owner)),
      };
    }
    return lastEndpoints;
  }
  return {
    confirmed(id: VertexId, fromTime: TimePoint, toTime: TimePoint): VertexId | undefined {
      if(!detached.has(id))return undefined;
      const {from,to,after}=endpointSets(fromTime,toTime);
      const carried=across(id,from,to);
      if(carried===undefined || !after.has(carried))return undefined;
      if(!provable(from,to))return undefined;
      return carried;
    },
    resolve(id: VertexId, fromTime: TimePoint, toTime: TimePoint): VertexId | undefined {
      const {from,to,before,after}=endpointSets(fromTime,toTime);
      return endpoints(id,from,to,before,after);
    },
  };
}
