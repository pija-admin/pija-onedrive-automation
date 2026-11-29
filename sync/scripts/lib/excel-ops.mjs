// 역동기화 스크립트(DB → 엑셀)가 엑셀을 SheetJS로 통째로 다시 저장하면 서식(열 너비·행 높이·줄바꿈·
// '숫자를 텍스트로' 경고 끄기)이 바뀐다. 그래서 스크립트는 "읽기 전 행"과 "고친 뒤 행"을 비교해
// 연산 목록(ops JSON)만 만들고, 실제 쓰기는 tools/xlsx_tool.py apply(서식 보존)가 한다.
// 변경이력(03_변경이력)도 xlsx_tool이 기존 history_id 형식대로 바뀐 칸마다 남긴다.
import { writeFileSync } from "node:fs";

const norm = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (Array.isArray(v)) return v.join(", ");
  const s = String(v);
  return s.trim() === "" ? null : s;
};
// 비교용: 줄바꿈(\r\n ↔ \n)·앞뒤 공백 차이는 같은 값으로 본다 — 엑셀은 \r\n, DB는 \n으로 저장된 출처 URL 목록이
// 많아서, 그대로 비교하면 의미 없는 변경 수백 칸과 변경이력이 매일 생긴다.
const cmp = (v) => { const s = norm(v); return s === null ? null : s.replace(/\r\n/g, "\n").trim(); };
export function buildOps({ sheet, key, before, after, log }) {
  const ops = [];
  const beforeMap = new Map(before.map((r) => [norm(r[key]), r]));
  for (const r of after) {
    const id = norm(r[key]);
    if (!id) continue;
    const b = beforeMap.get(id);
    if (!b) {
      const row = {};
      for (const [k, v] of Object.entries(r)) if (norm(v) !== null) row[k] = norm(v);
      ops.push({ op: "append", sheet, key, row, log });
      continue;
    }
    const set = {};
    for (const k of Object.keys(r)) if (cmp(r[k]) !== cmp(b[k])) set[k] = norm(r[k]);
    if (Object.keys(set).length) ops.push({ op: "update", sheet, key, id, set, log });
  }
  return ops;
}

export function writeOps(path, ops) {
  writeFileSync(path, JSON.stringify(ops, null, 1), "utf-8");
  console.log(`  엑셀 연산 ${ops.length}건 → ${path} (tools/xlsx_tool.py apply로 적용)`);
}
