// 관리자가 PIJA 앱에서 직접 수정하거나 새로 등록한 즐길거리 항목을, 엑셀 자동화가 실행되기 전에
// 먼저 마스터 엑셀(02_즐길거리마스터)로 반영하는 스크립트.
//
// 왜 필요한가: sync-fun-listings.mjs(엑셀 → DB)는 details.adminLockedFields에 있는 필드를
// "DB 쪽에 덮어쓰지 않는" 방식으로만 관리자 수정을 보호한다. 그런데 엑셀 파일 자체는 그 필드의
// 낡은 값을 계속 들고 있게 되고, 소스 리서치 에이전트의 master-index도 관리자가 앱에서 직접
// 새로 등록한 항목을 전혀 모른다(중복 리서치/중복 등록 위험). 이 스크립트가 그 간극을 메운다.
//
// 매일 자동화 파이프라인의 실행 순서:
//   1) reverse-sync-admin-edits.mjs   (이 파일 — DB의 관리자 수정 내용을 엑셀로)
//   2) 소스 리서치 에이전트           (master-sheet-tools.mjs로 엑셀 갱신)
//   3) sync-fun-listings.mjs          (엑셀 → DB, 관리자 잠금 필드는 보호)
//
// 무엇을 하는가:
//   - DB listings(cat='fun')중 아직 안 끝났거나(진행중/예정) 상시인 것만 읽는다(이미 종료된 건
//     관리자가 손댔어도 자동화 대상이 아니므로 안 건드림 — sync-fun-listings.mjs와 같은 원칙).
//   - details.entity_id가 없는 행(관리자가 앱에서 직접 신규 등록한 항목) → 새 entity_id를 발급해
//     DB에 기록하고, 엑셀 마스터 시트에도 새 행으로 추가한다.
//   - entity_id는 있지만 엑셀에 아직 없는 행 → 그대로 엑셀에 새 행으로 추가한다.
//   - entity_id가 있고 엑셀에도 있는 행 중 details.adminLockedFields에 값이 있는 행 → 그 잠긴
//     필드들만 골라 DB의 현재 값을 엑셀의 해당 컬럼에 덮어쓴다(그 외 필드는 리서치 에이전트가
//     채운 값이니 안 건드림).
//   - 관리자가 삭제한 항목(fun_listing_deleted_entities)이 엑셀에 아직 살아있으면 종료·보관 처리
//     해서 리서치 에이전트가 다시 만들지 않게 한다.
//
// 사용법:
//   node scripts/reverse-sync-admin-edits.mjs --dry-run
//   node scripts/reverse-sync-admin-edits.mjs

import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import XLSX from "xlsx";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { normalizeFunListingFromDb } from "../src/utils/funListing.js";
import { buildOps, writeOps } from "./lib/excel-ops.mjs";
import { fetchAll } from "./lib/fetch-all.mjs";

const OPS_OUT = process.env.OPS_OUT || "work/reverse-sync-ops.json";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "sync-output");
const DRY_RUN = process.argv.includes("--dry-run");

const MASTER_XLSX_PATH =
  process.env.MASTER_WORKBOOK_PATH ||
  "work/wb.xlsx";
const MASTER_SHEET = "02_즐길거리마스터";
const HISTORY_SHEET = "03_변경이력";

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// FUN_ADMIN_LOCKABLE_KEYS(앱 flat 필드명) → 엑셀 02_즐길거리마스터 컬럼명 + 값 변환.
// sync-fun-listings.mjs의 readMasterSheet()가 하는 매핑을 그대로 거꾸로 뒤집은 것 — 세 파일
// (여기, sync-fun-listings.mjs, src/utils/funListing.js의 FUN_ADMIN_LOCKABLE_KEYS)이 어긋나면
// 자동화가 같은 필드를 서로 다른 이름으로 취급하게 되니 필드를 추가/삭제할 때 항상 같이 고칠 것.
const FIELD_MAP = {
  title: { col: "title_ko" },
  titleEn: { col: "title_en" },
  desc: { col: "summary_ko" },
  descEn: { col: "summary_en" },
  funType: { col: "category" },
  attrCategory: { col: "subcategory" },
  attrSubcategory: { col: "detail_type" },
  organizer: { col: "organizer_name" },
  loc: { col: "area" },
  region: { col: "area" },
  address: { col: "address" },
  mrt: { col: "nearest_mrt" },
  accessNote: { col: "access_notes" },
  website: { col: "official_url" },
  mapsSearchUrl: { col: "map_url" },
  operatingStatus: { col: "lifecycle_status" },
  eventStart: { col: "start_date" },
  eventEnd: { col: "end_date" },
  eventTimeNote: { col: "event_time_note" },
  price: { col: "price_text", toExcel: (v) => (v === null || v === undefined || v === "" ? null : String(v)) },
  free: { col: "free_status", toExcel: (v) => (v ? "Y" : "N") },
  hoursNote: { col: "operating_hours" },
  reservationNote: { col: "booking_policy" },
  indoor: { col: "indoor_outdoor" },
  recommendedDuration: { col: "duration_min" },
  recommendedTime: { col: "recommended_visit_time" },
  priority: { col: "first_time_priority" },
  strollerNote: { col: "stroller_access" },
  wheelchairNote: { col: "wheelchair_access" },
  rainNote: { col: "rain_suitability" },
  kidsFriendly: { col: "family_suitability", toExcel: (v) => (v ? "예" : "아니오") },
  photoSpot: { col: "photo_spot", toExcel: (v) => (v ? "예" : "아니오") },
  travelerTip: { col: "traveler_tip_ko" },
  searchTagsArr: { col: "search_tags", toExcel: (v) => (Array.isArray(v) && v.length ? v.join(", ") : null) },
  lastConfirmed: { col: "last_verified" },
  contentType: { col: "content_type" },
};

function excelValueFor(flatKey, flatRecord) {
  const spec = FIELD_MAP[flatKey];
  if (!spec) return null;
  const raw = flatRecord[flatKey];
  const val = spec.toExcel ? spec.toExcel(raw) : (raw === undefined ? null : raw);
  return { col: spec.col, val };
}

function nextIdInSeries(existingIds, prefix, pad) {
  let max = 0;
  for (const id of existingIds) {
    if (!id || !id.startsWith(prefix)) continue;
    const n = parseInt(id.slice(prefix.length), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(pad, "0")}`;
}

async function fetchActiveFunRows(supabase, today) {
  return await fetchAll(() => supabase.from("listings").select("*").eq("cat", "fun")
    .or(`event_end.is.null,event_end.gte.${today}`));
}

async function fetchDeletedEntityIds(supabase) {
  const { data, error } = await supabase.from("fun_listing_deleted_entities").select("entity_id");
  if (error) throw error;
  return new Set(data.map(r => r.entity_id));
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error(".env에 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY를 설정해주세요.");
  const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  console.log(`[${new Date().toISOString()}] 관리자 수정 내용 역동기화 시작 (DB → 엑셀)${DRY_RUN ? " (--dry-run)" : ""}`);

  const today = todayIso();
  const dbRows = await fetchActiveFunRows(supabase, today);
  const deletedEntityIds = await fetchDeletedEntityIds(supabase);
  console.log(`  DB 활성(진행중/예정/상시) 즐길거리 ${dbRows.length}건, 관리자 삭제 기록 ${deletedEntityIds.size}건`);

  const wb = XLSX.readFile(MASTER_XLSX_PATH, { cellDates: true });
  const masterSheet = wb.Sheets[MASTER_SHEET];
  if (!masterSheet) throw new Error(`시트를 찾을 수 없음: ${MASTER_SHEET}`);
  const masterRows = XLSX.utils.sheet_to_json(masterSheet, { defval: null });
  const masterBefore = structuredClone(masterRows);
  const masterColumns = Object.keys(masterRows[0]);
  // admin_locked_fields는 기존 시트에 없을 수 있는 새 컬럼이라, 없으면 헤더에 추가해서
  // json_to_sheet가 값을 실제로 써주게 한다(header 목록에 없는 컬럼은 값이 있어도 버려진다).
  if (!masterColumns.includes("admin_locked_fields")) {
    masterColumns.push("admin_locked_fields");
    for (const r of masterRows) if (!("admin_locked_fields" in r)) r.admin_locked_fields = null;
  }
  const masterByEntityId = new Map(masterRows.map(r => [r.entity_id, r]));
  const existingEntityIds = new Set(masterRows.map(r => r.entity_id).filter(Boolean));

  const historySheet = wb.Sheets[HISTORY_SHEET];
  const historyRows = historySheet ? XLSX.utils.sheet_to_json(historySheet, { defval: null }) : [];
  const historyColumns = historyRows[0]
    ? Object.keys(historyRows[0])
    : ["history_id", "changed_at", "entity_id", "change_type", "title", "field_name", "old_value", "new_value", "reason", "source_url"];

  let historyMax = 0;
  for (const id of historyRows.map(r => r.history_id)) {
    if (!id || !String(id).startsWith("H")) continue;
    const n = parseInt(String(id).slice(1), 10);
    if (!Number.isNaN(n) && n > historyMax) historyMax = n;
  }
  function addHistory(entityId, title, fieldName, oldValue, newValue) {
    historyMax += 1;
    historyRows.push({
      history_id: `H${String(historyMax).padStart(5, "0")}`, changed_at: today, entity_id: entityId,
      change_type: "ADMIN_SYNC", title, field_name: fieldName, old_value: oldValue ?? "", new_value: newValue ?? "",
      reason: "관리자가 앱에서 직접 수정/등록한 내용을 엑셀에 반영", source_url: "",
    });
  }

  const log = { newEntityIds: [], newExcelRows: [], updatedFields: [], closedInExcel: [], errors: [] };
  const idBackfillWrites = [];

  for (const dbRow of dbRows) {
    const flat = normalizeFunListingFromDb(dbRow);
    let entityId = dbRow.details?.entityId;

    // 1) entity_id가 없는 관리자 신규 등록 항목 → 새 entity_id 발급
    if (!entityId) {
      const recordKind = flat.funType === "관광명소" ? "ATTRACTION" : "EVENT";
      entityId = recordKind === "ATTRACTION"
        ? nextIdInSeries([...existingEntityIds], "SGA-", 4)
        : nextIdInSeries([...existingEntityIds], "SEM-C-", 4);
      existingEntityIds.add(entityId);
      log.newEntityIds.push({ dbId: dbRow.id, entityId, title: flat.title });
      idBackfillWrites.push({ dbId: dbRow.id, mergedDetails: { ...dbRow.details, entityId } });
    }

    // 2) 엑셀에 아직 없는 항목(방금 발급한 entity_id 포함) → 새 행 추가
    if (!masterByEntityId.has(entityId)) {
      const recordKind = flat.funType === "관광명소" ? "ATTRACTION" : "EVENT";
      const newRow = { entity_id: entityId, record_kind: recordKind };
      for (const c of masterColumns) if (!(c in newRow)) newRow[c] = null;
      newRow.title_ko = flat.title ?? null;
      newRow.title_en = flat.titleEn || null;
      newRow.summary_ko = flat.desc || null;
      newRow.summary_en = flat.descEn || null;
      newRow.category = flat.funType || null;
      newRow.subcategory = flat.attrCategory || null;
      newRow.detail_type = flat.attrSubcategory || null;
      newRow.organizer_name = flat.organizer || null;
      newRow.area = flat.loc || flat.region || null;
      newRow.address = flat.address || null;
      newRow.nearest_mrt = flat.mrt || null;
      newRow.access_notes = flat.accessNote || null;
      newRow.official_url = flat.website || null;
      newRow.map_url = flat.mapsSearchUrl || null;
      newRow.lifecycle_status = flat.operatingStatus || null;
      newRow.start_date = flat.eventStart || null;
      newRow.end_date = flat.eventEnd || null;
      newRow.event_time_note = flat.eventTimeNote || null;
      newRow.price_text = flat.price != null && flat.price !== "" ? String(flat.price) : null;
      newRow.free_status = flat.free ? "Y" : "N";
      newRow.operating_hours = flat.hoursNote || null;
      newRow.booking_policy = flat.reservationNote || null;
      newRow.indoor_outdoor = flat.indoor || null;
      newRow.duration_min = flat.recommendedDuration ?? null;
      newRow.recommended_visit_time = flat.recommendedTime || null;
      newRow.first_time_priority = flat.priority || null;
      newRow.stroller_access = flat.strollerNote || null;
      newRow.wheelchair_access = flat.wheelchairNote || null;
      newRow.rain_suitability = flat.rainNote || null;
      newRow.family_suitability = flat.kidsFriendly ? "예" : "아니오";
      newRow.photo_spot = flat.photoSpot ? "예" : "아니오";
      newRow.traveler_tip_ko = flat.travelerTip || null;
      newRow.search_tags = Array.isArray(flat.searchTagsArr) && flat.searchTagsArr.length ? flat.searchTagsArr.join(", ") : null;
      newRow.last_verified = flat.lastConfirmed || today;
      newRow.content_type = flat.contentType || null;
      newRow.publish_status = "게시";
      newRow.release_gate = "게시가능";
      newRow.review_notes = "관리자가 앱에서 직접 등록함(자동 역동기화로 엑셀에 추가)";

      masterRows.push(newRow);
      masterByEntityId.set(entityId, newRow);
      log.newExcelRows.push({ entityId, title: newRow.title_ko });
      addHistory(entityId, newRow.title_ko, "(신규)", "", "관리자 직접 등록");
      continue; // 새로 만든 행이니 잠금 필드 비교는 필요 없음(이미 전부 반영함)
    }

    // 3) 이미 엑셀에 있는 항목 → adminLockedFields만 골라서 덮어씀
    const lockedFields = dbRow.details?.adminLockedFields || [];
    if (lockedFields.length === 0) continue;
    const excelRow = masterByEntityId.get(entityId);
    // 잠긴 필드의 값만 덮어쓰는 게 아니라, "이 컬럼들은 손대지 마세요"라고 리서치 에이전트에게
    // 알려주는 admin_locked_fields 컬럼도 같이 채운다(00_README 신규 규칙 참고) — 값 자체를
    // 복원해도 그 다음 리서치 단계가 다시 덮어쓰면 소용없으므로, 눈에 보이는 잠금 표시가 필요하다.
    const lockedCols = [...new Set(lockedFields.map(k => FIELD_MAP[k]?.col).filter(Boolean))];
    if (lockedCols.length > 0) {
      const newLockNote = lockedCols.join(", ");
      if (excelRow.admin_locked_fields !== newLockNote) {
        const oldLockNote = excelRow.admin_locked_fields;
        excelRow.admin_locked_fields = newLockNote;
        addHistory(entityId, flat.title, "admin_locked_fields", oldLockNote, newLockNote);
      }
    }
    for (const flatKey of lockedFields) {
      const mapped = excelValueFor(flatKey, flat);
      if (!mapped) continue; // FIELD_MAP에 없는 키(앱 전용 필드 등)는 건너뜀
      const oldVal = excelRow[mapped.col];
      const newVal = mapped.val;
      const changed = Array.isArray(newVal) || Array.isArray(oldVal)
        ? JSON.stringify(newVal || []) !== JSON.stringify(oldVal || [])
        : (oldVal ?? null) !== (newVal ?? null);
      if (!changed) continue;
      excelRow[mapped.col] = newVal;
      log.updatedFields.push({ entityId, title: flat.title, col: mapped.col, oldVal, newVal });
      addHistory(entityId, flat.title, mapped.col, oldVal, newVal);
    }
  }

  // 4) 관리자가 삭제했는데 엑셀엔 아직 살아있는 항목 → 종료·보관 처리
  for (const entityId of deletedEntityIds) {
    const excelRow = masterByEntityId.get(entityId);
    if (!excelRow) continue;
    if (excelRow.lifecycle_status === "종료" && excelRow.publish_status === "종료·보관") continue;
    const prevStatus = excelRow.lifecycle_status;
    excelRow.lifecycle_status = "종료";
    excelRow.publish_status = "종료·보관";
    excelRow.review_notes = "관리자가 앱에서 직접 삭제함(리서치 에이전트가 다시 만들지 않도록 종료 처리)";
    log.closedInExcel.push({ entityId, title: excelRow.title_ko });
    addHistory(entityId, excelRow.title_ko, "lifecycle_status", prevStatus, "종료(관리자 삭제)");
  }

  console.log(`  신규 entity_id 발급 ${log.newEntityIds.length}건, 엑셀 신규 행 추가 ${log.newExcelRows.length}건, 잠금 필드 반영 ${log.updatedFields.length}건, 삭제로 인한 종료 처리 ${log.closedInExcel.length}건`);

  if (!DRY_RUN) {
    for (const w of idBackfillWrites) {
      const { error } = await supabase.from("listings").update({ details: w.mergedDetails }).eq("id", w.dbId);
      if (error) log.errors.push({ dbId: w.dbId, action: "backfill entity_id", error: error.message });
    }
  }
  // PIJA: 엑셀을 직접 저장하지 않고 서식 보존 도구용 연산만 만든다(sync/scripts/lib/excel-ops.mjs 참고).
  // 변경이력은 xlsx_tool이 바뀐 칸마다 ADMIN_SYNC로 남긴다(위 historyRows는 쓰지 않음).
  writeOps(OPS_OUT, buildOps({
    sheet: MASTER_SHEET, key: "entity_id", before: masterBefore, after: masterRows,
    log: { change_type: "ADMIN_SYNC", reason: "관리자가 앱에서 직접 수정/등록/삭제한 내용을 엑셀에 반영" },
  }));

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const logPath = join(OUTPUT_DIR, `reverse-sync-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(logPath, JSON.stringify(log, null, 2), "utf-8");
  console.log(`  로그: ${logPath}`);
  if (log.errors.length > 0) console.log(`  오류 ${log.errors.length}건 — ${logPath} 확인`);
}

main().catch(err => {
  console.error("역동기화 실패:", err);
  process.exit(1);
});
