// Supabase(PostgREST)는 한 번에 최대 1000행만 돌려준다 — 그 이상은 조용히 잘린다.
// 2026-12-29 즐길거리가 1000건을 넘자 중복 확인용 목록에서 일부가 빠져 같은 장소(국립 난초원 등)가
// 다시 등록됐다. 목록을 읽는 곳은 모두 이 함수로 1000행씩 끝까지 읽는다.
// makeQuery: () => supabase.from(...).select(...).eq(...) 처럼 매번 새 쿼리를 만들어 돌려주는 함수.
export async function fetchAll(makeQuery, pageSize = 1000) {
  const out = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().order("id", { ascending: true }).range(from, from + pageSize - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < pageSize) return out;
  }
}
