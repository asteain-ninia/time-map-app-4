// B465: 一つの錨境の証明。実在する引用と明示された有向対応だけを扱う純粋関数。
import type { VertexId } from '../domain/ids';

export type Links = Map<VertexId, Set<VertexId>>;
export function link(links: Links, from: VertexId, to: VertexId): void {
  let ends = links.get(from);
  if (ends === undefined) links.set(from, ends = new Set());
  ends.add(to);
}
export function connect(links: Links, a: VertexId, b: VertexId): void {
  link(links,a,b); link(links,b,a);
}
export function component(links: Links, seed: VertexId): Set<VertexId> {
  const seen = new Set([seed]);
  for (const id of seen) for (const next of links.get(id) ?? []) seen.add(next);
  return seen;
}
export interface BoundaryTable {
  readonly before: ReadonlySet<VertexId>;
  readonly after: ReadonlySet<VertexId>;
  readonly forward: ReadonlyMap<VertexId, VertexId>;
  readonly backward: ReadonlyMap<VertexId, VertexId>;
  readonly uncertain: ReadonlySet<VertexId>;
}

/** 明示された付け替えだけを辺にする。同じ組の両端に、実際の角が各1つあるときだけ選ぶ。
 * 順方向にも読めることが必要。途中に別の角がある・分岐・合流・輪になる場合は推測しない。 */
export function buildBoundaryTable(before: ReadonlySet<VertexId>, after: ReadonlySet<VertexId>, directed: Links): BoundaryTable {
  const connected: Links = new Map();
  for (const [from, targets] of directed)
    for (const to of targets) connect(connected,from,to);
  const forward = new Map<VertexId,VertexId>();
  const backward = new Map<VertexId,VertexId>();
  const seen = new Set<VertexId>();
  const uncertain = new Set<VertexId>();
  for (const seed of connected.keys()) {
    if (seen.has(seed)) continue;
    const group = component(connected,seed);
    for (const id of group) seen.add(id);
    const old = [...group].filter(id=>before.has(id));
    const next = [...group].filter(id=>after.has(id));
    if (old.length===1 && next.length===1 && old[0]===next[0]) continue;
    // 別の角とつながる組では、番号が残っていても途中の同一性を証明できない。
    const markUncertain=()=>{for(const id of [...old,...next])uncertain.add(id);};
    if (old.length !== 1 || next.length !== 1) {markUncertain();continue;}
    const from = old[0]!, to = next[0]!;
    // 1 対 1 の直列だけ。過去の書き置きと別の吸着が混在して分岐する組は、
    // 実際の操作順を断定できないので両端の既存規則へ戻す。
    const incoming = new Map<VertexId,number>();
    for (const id of group) for (const target of directed.get(id) ?? [])
      incoming.set(target,(incoming.get(target) ?? 0)+1);
    if ([...group].some(id=>(directed.get(id)?.size ?? 0)>1 || (incoming.get(id) ?? 0)>1)) {markUncertain();continue;}
    const path = new Set<VertexId>();
    let current = from;
    while (current !== to && !path.has(current)) {
      path.add(current);
      const ends = directed.get(current);
      if (ends?.size !== 1) break;
      current = [...ends][0]!;
    }
    // 終点の後にも辺があれば、その年にどの書き置きまで当てたか不明。
    if (current !== to || (directed.get(to)?.size ?? 0)>0 || (incoming.get(from) ?? 0)>0) {markUncertain();continue;}
    forward.set(from,to); backward.set(to,from);
  }
  return {before,after,forward,backward,uncertain};
}
