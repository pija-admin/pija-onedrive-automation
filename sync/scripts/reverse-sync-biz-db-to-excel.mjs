// 업체검색(localbiz) DB의 현재 값을 자동화 워크북 02_업체검색마스터로 되돌려 쓴다.
//
// 왜 필요한가: 권역 재분류(reassign-biz-districts.mjs), 설명 정리·재생성(strip/regenerate-biz-desc.mjs),
// MRT 보정(fix-biz-mrt-outliers.mjs) 등으로 DB는 손봤지만, 엑셀은 낡은 값을 그대로 들고 있다.
// 다음 sync-biz-listings.mjs(엑셀 → DB) 실행 때 summary_ko/nearest_mrt 등이 엑셀의 옛 값으로
// 되돌아가는 걸 막으려면, 먼저 DB의 현재 값을 엑셀에 반영해둬야 한다.
//
// 매일 파이프라인 순서(즐길거리 reverse-sync-admin-edits.mjs와 같은 자리):
//   1) 이 스크립트 (DB → 엑셀)
//   2) 소스 리서치 에이전트 (엑셀 갱신)
//   3) sync-biz-listings.mjs (엑셀 → DB)
//
// 무엇을 하는가:
//   - entity_id가 엑셀 02_업체검색마스터에 있는 DB 행 → 아래 SYNC_FIELDS를 DB 값으로 덮어쓴다.
//   - entity_id가 엑셀에 없는 DB 행(관리자 앱 직접 등록 등) → 엑셀에 새 행으로 추가한다.
//   - 03_변경이력에 무엇이 바뀌었는지 남긴다.
//   - loc(권역)는 주소 지오코딩으로 관리하지만(sync는 area→loc를 건너뜀), 참조·검색용으로
//     엑셀 area에도 DB loc 값을 채워 넣는다.
//
// 사용법:
//   node scripts/reverse-sync-biz-db-to-excel.mjs --dry-run
//   node scripts/reverse-sync-biz-db-to-excel.mjs

import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import XLSX from "xlsx";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildOps, writeOps } from "./lib/excel-ops.mjs";

const OPS_OUT = process.env.OPS_OUT || "work/reverse-sync-ops.json";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "sync-output");
const DRY_RUN = process.argv.includes("--dry-run");

const MASTER_XLSX_PATH =
  process.env.BIZ_MASTER_WORKBOOK_PATH ||
  "work/wb.xlsx";
const MASTER_SHEET = "02_업체검색마스터";
const HISTORY_SHEET = "03_변경이력";

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function nz(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") { const t = v.trim(); return t === "" ? null : t; }
  if (typeof v === "number" && Number.isNaN(v)) return null;
  return v;
}
const same = (a, b) => (nz(a) ?? null) === (nz(b) ?? null);

// BIZ_ADMIN_LOCKABLE_KEYS(src/utils/bizListing.js, 앱 flat 필드명) → 이 엑셀 컬럼명. 관리자가
// 앱에서 직접 고친 필드를 admin_locked_fields 컬럼에 사람이 읽을 수 있는 컬럼명으로 적어두면,
// 마스터 시트를 채우는 리서치 에이전트가 그 컬럼은 절대 건드리지 않는다(00_README 18번 참고).
// openHours는 엑셀에 별도 컬럼이 없어 hoursNote와 같은 operating_hours 컬럼을 공유한다.
// 이 매핑이 src/utils/bizListing.js의 목록과 어긋나면 잠긴 필드가 엑셀에 안 보이게 되니 같이 고칠 것.
const LOCK_FIELD_TO_COL = {
  title: "title_ko", titleEn: "title_en", desc: "summary_ko", bizType: "category",
  subcategoryFree: "subcategory_free", tagline: "tagline_ko", address: "address",
  building: "building", mrt: "nearest_mrt", phone: "phone", website: "website",
  instagram: "instagram", hoursNote: "operating_hours", openHours: "operating_hours",
  priceRange: "price_range", lastConfirmed: "last_verified",
  menu: "05_메뉴", // 앱에서 메뉴를 직접 고친 업체 — 리서치 에이전트가 05_메뉴 시트의 그 업체 행을 건드리지 않게
};

// 엑셀 컬럼 ← DB 행에서 값을 뽑는 함수. sync-biz-listings.mjs readMasterSheet()의 역방향.
const SYNC_FIELDS = [
  ["title_ko", r => r.title],
  ["title_en", r => nz(r.title_en) && nz(r.title_en) !== nz(r.title) ? r.title_en : null],
  ["summary_ko", r => r.description],
  ["summary_en", r => r.details?.descEn ?? null],
  ["area", r => r.loc], // 참조용(지오코딩이 실제 loc을 관리)
  ["address", r => r.address],
  ["emoji", r => r.emoji],
  ["category", r => r.details?.bizType ?? null],
  ["subcategory_free", r => r.details?.subcategoryFree ?? null],
  ["tagline_ko", r => r.details?.tagline ?? null],
  ["tagline_en", r => r.details?.taglineEn ?? null],
  ["building", r => r.details?.building ?? null],
  ["nearest_mrt", r => r.details?.mrt ?? null],
  ["phone", r => r.details?.phone ?? null],
  ["website", r => r.details?.website ?? null],
  ["instagram", r => r.details?.instagram ?? null],
  ["google_maps_url", r => r.details?.mapsSearchUrl ?? null],
  ["operating_hours", r => r.details?.hoursNote ?? null],
  ["lifecycle_status", r => r.details?.operatingStatus ?? null],
  ["price_range", r => r.details?.priceRange ?? null],
  ["signature_items", r => r.details?.signatureItems ?? null],
  ["review_site", r => r.details?.reviewSite ?? null],
  ["google_rating_ref", r => r.details?.googleRatingRef ?? null],
  ["google_review_count_ref", r => r.details?.googleReviewCountRef ?? null],
  ["info_confidence", r => r.details?.infoConfidence ?? null],
  ["last_verified", r => r.details?.lastConfirmed ?? null],
  ["review_notes", r => r.details?.reviewNotes ?? null],
  ["source_urls", r => r.details?.sourceUrls ?? null],
  // 관리자가 손댄 필드 목록을 컬럼명으로 적어둔다 — 리서치 에이전트가 이 값을 보고 해당
  // 컬럼을 건너뛴다. 한 번 잠긴 필드는 계속 누적만 되고(잠금 해제는 관리자가 직접 요청할 때만),
  // 이미 채워진 값을 빈 값으로 되돌리진 않는다(SYNC_FIELDS 루프가 null을 건너뛰므로).
  ["admin_locked_fields", r => {
    const locked = r.details?.adminLockedFields || [];
    if (locked.length === 0) return null;
    const cols = [...new Set(locked.map(k => LOCK_FIELD_TO_COL[k]).filter(Boolean))];
    return cols.length > 0 ? cols.join(", ") : null;
  }],
];

async function main() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error(".env에 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY를 설정해주세요.");
  const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const today = todayIso();

  console.log(`[${new Date().toISOString()}] 업체검색 DB → 엑셀 역동기화${DRY_RUN ? " (--dry-run)" : ""}`);
  console.log(`  엑셀: ${MASTER_XLSX_PATH}`);

  const dbRows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("listings").select("*").eq("cat", "localbiz").range(from, from + 999);
    if (error) throw error;
    dbRows.push(...data);
    if (data.length < 1000) break;
  }
  console.log(`  DB localbiz ${dbRows.length}건`);

  const wb = XLSX.readFile(MASTER_XLSX_PATH, { cellDates: true });
  const sheet = wb.Sheets[MASTER_SHEET];
  if (!sheet) throw new Error(`시트를 찾을 수 없음: ${MASTER_SHEET}`);
  const masterRows = XLSX.utils.sheet_to_json(sheet, { defval: null });
  const masterBefore = structuredClone(masterRows);
  const masterColumns = Object.keys(masterRows[0] || {});
  // admin_locked_fields는 기존 시트에 없을 수 있는 새 컬럼이라, 없으면 헤더에 추가해서
  // json_to_sheet가 값을 실제로 써주게 한다(header 목록에 없는 컬럼은 값이 있어도 버려진다).
  if (!masterColumns.includes("admin_locked_fields")) {
    masterColumns.push("admin_locked_fields");
    for (const r of masterRows) if (!("admin_locked_fields" in r)) r.admin_locked_fields = null;
  }
  const byEntityId = new Map(masterRows.map(r => [nz(r.entity_id), r]).filter(([k]) => k));

  const historySheet = wb.Sheets[HISTORY_SHEET];
  const historyRows = historySheet ? XLSX.utils.sheet_to_json(historySheet, { defval: null }) : [];
  const historyColumns = historyRows[0] ? Object.keys(historyRows[0])
    : ["history_id", "changed_at", "entity_id", "change_type", "title", "field_name", "old_value", "new_value", "reason", "source_url"];
  let historyMax = 0;
  for (const id of historyRows.map(r => r.history_id)) {
    const n = parseInt(String(id || "").replace(/^H/, ""), 10);
    if (!Number.isNaN(n) && n > historyMax) historyMax = n;
  }
  const addHistory = (entityId, title, field, oldV, newV) => {
    historyMax += 1;
    historyRows.push({
      history_id: `H${String(historyMax).padStart(5, "0")}`, changed_at: today, entity_id: entityId,
      change_type: "DB_SYNC", title, field_name: field, old_value: oldV ?? "", new_value: newV ?? "",
      reason: "DB의 현재 값(권역 재분류·설명 재생성·MRT 보정 등)을 엑셀에 반영", source_url: "",
    });
  };

  const log = { updatedRows: 0, updatedFields: 0, newRows: 0, noEntityId: [], details: [] };

  for (const row of dbRows) {
    const entityId = nz(row.details?.entityId);
    if (!entityId) { log.noEntityId.push({ id: row.id, title: row.title }); continue; }

    let xr = byEntityId.get(entityId);
    if (!xr) {
      xr = {};
      for (const c of masterColumns) xr[c] = null;
      xr.entity_id = entityId;
      xr.publish_status = "게시";
      xr.release_gate = "게시가능";
      xr.review_notes = "DB에 있으나 엑셀에 없던 행 — 역동기화로 추가";
      masterRows.push(xr);
      byEntityId.set(entityId, xr);
      log.newRows += 1;
      addHistory(entityId, row.title, "(신규)", "", "DB → 엑셀 추가");
    }

    let touched = false;
    for (const [col, pick] of SYNC_FIELDS) {
      if (!masterColumns.includes(col)) continue;
      const newV = pick(row);
      if (newV === null || newV === undefined) continue; // DB에 값이 없으면 엑셀 값 유지
      if (same(xr[col], newV)) continue;
      addHistory(entityId, row.title, col, xr[col], newV);
      log.details.push({ entityId, title: row.title, col, from: xr[col], to: newV });
      xr[col] = newV;
      touched = true;
      log.updatedFields += 1;
    }
    if (touched) log.updatedRows += 1;
  }

  console.log(`  엑셀 행 수정 ${log.updatedRows}건(필드 ${log.updatedFields}개), 신규 행 ${log.newRows}건, entity_id 없는 DB행 ${log.noEntityId.length}건(건너뜀)`);

  // PIJA: 엑셀을 직접 저장하지 않고 서식 보존 도구용 연산만 만든다(sync/scripts/lib/excel-ops.mjs 참고).
  // 변경이력은 xlsx_tool이 기존 HIST-###### 형식으로 바뀐 칸마다 DB_SYNC로 남긴다(위 historyRows는 쓰지 않음 —
  // 원래 코드는 "H00001"부터 새로 매겨 기존 HIST- 번호와 형식이 어긋났다).
  writeOps(OPS_OUT, buildOps({
    sheet: MASTER_SHEET, key: "entity_id", before: masterBefore, after: masterRows,
    log: { change_type: "DB_SYNC", reason: "DB의 현재 값(관리자 수정·권역 재분류 등)을 엑셀에 반영" },
  }));

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const logPath = join(OUTPUT_DIR, `biz-reverse-sync-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(logPath, JSON.stringify(log, null, 2), "utf-8");
  console.log(`  로그: ${logPath}`);
}

main().catch(e => { console.error("역동기화 실패:", e); process.exit(1); });
