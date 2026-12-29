// 즐길거리(cat="fun") 마스터 스프레드시트 → Supabase 자동 동기화 스크립트.
// 매일 한 번(Windows 작업 스케줄러) 실행되도록 설계되었습니다: scripts/run-daily-sync.ps1 참고.
//
// 읽는 파일: PIJA_ThingsToDo_Automation.xlsx (2026-08-22 재설계) — 소스 리서치 에이전트가
// scripts/master-sheet-tools.mjs로 직접 관리하는 그 워크북입니다. 02_즐길거리마스터 시트가
// 이미 우리 앱이 쓰는 컬럼만 담고 있어서, 예전처럼 별도 정제 파일을 다시 뽑아내는 중간 단계가
// 필요 없습니다 — 이 파일을 그대로 읽습니다.
//
// 무엇을 하는가:
//   1) 마스터 엑셀(02_즐길거리마스터 시트)을 읽어 entity_id 기준으로 DB의 listings(cat='fun')와 비교합니다.
//   2) 엑셀에는 있지만 DB에 없는 entity_id → 새 리스팅으로 등록합니다.
//   3) 이미 DB에 있는 entity_id →
//      - 종료된 행사(엑셀의 end_date가 오늘보다 과거)는 아예 건드리지 않습니다.
//      - 카테고리(funType/attrCategory/attrSubcategory)는 절대 바꾸지 않습니다 — 관리자가
//        수동으로 잘못된 분류를 고치는 영역이라 자동화가 덮어쓰면 안 됩니다.
//      - 관리자가 수정화면에서 실제로 손댄 필드(details.adminLockedFields, src/App.jsx의
//        handleSaveFunEdit에서 기록됨)도 건드리지 않습니다.
//      - 그 외 필드는 엑셀 값과 DB 값이 다를 때만 업데이트합니다(값이 같으면 그냥 넘어감).
//      - 시작일·종료일이 둘 다 없는(상시 진행) 항목은 operatingStatus를 "진행중"으로 강제합니다
//        (operatingStatus 자체가 관리자에 의해 잠겨있지 않은 경우에만).
//
// 사용법:
//   node scripts/sync-fun-listings.mjs --dry-run   → 실제로 아무것도 바꾸지 않고 무엇을 할지만 로그로 출력
//   node scripts/sync-fun-listings.mjs             → 실제로 Supabase에 반영

import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import XLSX from "xlsx";
import { geocodeFunListings } from "./geocode-fun-listings.mjs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fetchAll } from "./lib/fetch-all.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "sync-output");
const DRY_RUN = process.argv.includes("--dry-run");

const MASTER_XLSX_PATH =
  process.env.MASTER_WORKBOOK_PATH ||
  "work/wb.xlsx";
const SHEET_NAME = "02_즐길거리마스터";

// ---------------------------------------------------------------------------
// 0) 카테고리·자동화 보호 필드 — 여기 있는 건 엑셀 값이 바뀌어도 절대 자동으로 안 씀
// ---------------------------------------------------------------------------
const CATEGORY_FIELDS = new Set(["funType", "attrCategory", "attrSubcategory"]);
// 사진 파이프라인·앱이 자체적으로 관리하는 필드 — 마스터 시트로 덮어쓰면 안 됨
const PIPELINE_MANAGED_FIELDS = new Set(["coverThumbnail", "imageStatus", "imageRightsNote"]);

const CATEGORY_EMOJI = {
  "관광명소": "🗺️", "액티비티": "🎢", "공원·산책": "🌳", "이벤트": "🏃", "공연": "🎤", "축제·행사": "🎪",
  "전시·박물": "🖼️", "푸드": "🍜", "쇼핑": "🛍️", "한인행사": "🤝", "프로모션": "🎟️",
};

// 마스터 시트의 category 값은 이제 앱과 같은 이름을 그대로 쓴다 — 여기서는 주최자·제목에
// "한인"/"교민"이 들어간 항목이나, 이름에 "한인"/"교민"이 안 들어가도 실질적으로 한인 단체인
// 주최자(KOTRA 등 싱가포르 주재 한국 정부·공공기관, 생명의전화 같은 한인 대상 비영리단체)의
// 행사를 한인행사로 분류하는 안전장치만 남겨둔다(엑셀에 이 카테고리를 깜빡 잊고 안 넣은
// 채 새 행사가 추가되는 경우를 대비).
const KOREAN_ORG_KEYWORDS = ["한인", "교민", "KOTRA", "코트라", "생명의전화", "대사관", "한국문화원", "주싱가포르 대한민국"];
function classifyFunType(rawCategory, organizer, title) {
  const org = (organizer || "").toUpperCase();
  const t = (title || "").toUpperCase();
  if (KOREAN_ORG_KEYWORDS.some(k => org.includes(k.toUpperCase()) || t.includes(k.toUpperCase()))) return "한인행사";
  return rawCategory;
}

function nz(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" && Number.isNaN(v)) return null;
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  return v;
}
function toNum(v) {
  const n = nz(v);
  if (n === null) return null;
  const f = Number(n);
  return Number.isNaN(f) ? null : f;
}
// 엑셀 날짜 셀은 xlsx가 cellDates:true로 읽으면 JS Date가 됨 — UTC 변환 없이 로컬 필드로 직접 포맷
function toIsoDate(v) {
  const val = nz(v);
  if (val === null) return null;
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}
function todayIso() {
  return toIsoDate(new Date());
}

// ---------------------------------------------------------------------------
// 1) 엑셀 읽기 → entity_id 기준 맵
// ---------------------------------------------------------------------------
function readMasterSheet() {
  const wb = XLSX.readFile(MASTER_XLSX_PATH, { cellDates: true });
  const sheet = wb.Sheets[SHEET_NAME];
  if (!sheet) throw new Error(`시트 "${SHEET_NAME}"를 찾을 수 없습니다. 파일: ${MASTER_XLSX_PATH}`);
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null }); // 헤더가 1번째 행

  const byEntityId = new Map();
  for (const r of rows) {
    const entityId = nz(r["entity_id"]);
    if (!entityId) continue; // entity_id 없는 행(빈 줄 등)은 건너뜀

    const rawCategory = nz(r["category"]);
    const organizerName = nz(r["organizer_name"]);
    const titleKo = nz(r["title_ko"]);
    const category = classifyFunType(rawCategory, organizerName, titleKo);
    const kidsRaw = nz(r["family_suitability"]) || "";
    const searchTags = nz(r["search_tags"]);
    const tagsArr = searchTags ? searchTags.split(",").map(t => t.trim()).filter(Boolean) : [];
    const eventStart = toIsoDate(r["start_date"]);
    const eventEnd = toIsoDate(r["end_date"]);

    const flatDetails = {
      funType: category,
      richInfo: true,
      contentType: nz(r["content_type"]),
      descEn: nz(r["summary_en"]),
      attrCategory: nz(r["subcategory"]),
      // detail_type에 "프로모션 후보·공식약관 확인필요" 같은 리서치 메모가 들어오는 경우가 있어 상세화면 "카테고리"에
      // 그대로 노출됐다(2026-11-15) — 확인필요·후보 메모는 세부유형으로 쓰지 않는다.
      attrSubcategory: /확인\s*필요|후보/.test(nz(r["detail_type"]) || "") ? null : nz(r["detail_type"]),
      region: nz(r["area"]),
      mrt: nz(r["nearest_mrt"]),
      accessNote: nz(r["access_notes"]),
      indoor: nz(r["indoor_outdoor"]),
      hoursNote: nz(r["operating_hours"]),
      recommendedDuration: toNum(r["duration_min"]),
      recommendedTime: nz(r["recommended_visit_time"]),
      kidsFriendly: !kidsRaw.includes("아니오") && (kidsRaw.includes("예") || kidsRaw.includes("추천")),
      strollerNote: nz(r["stroller_access"]),
      wheelchairNote: nz(r["wheelchair_access"]),
      rainNote: nz(r["rain_suitability"]),
      photoSpot: nz(r["photo_spot"]) === "예",
      reservationNote: nz(r["booking_policy"]),
      priority: nz(r["first_time_priority"]),
      travelerTip: nz(r["traveler_tip_ko"]),
      searchTagsArr: tagsArr,
      mapsSearchUrl: nz(r["map_url"]),
      website: nz(r["official_url"]),
      googleRatingRef: toNum(r["google_rating_ref"]),
      googleReviewCountRef: toNum(r["google_review_count_ref"]),
      googleReviewUrl: nz(r["google_review_url"]),
      organizer: organizerName,
      infoConfidence: nz(r["info_confidence"]),
      operatingStatus: nz(r["lifecycle_status"]),
      lastConfirmed: nz(r["last_verified"]),
      recurrenceType: nz(r["recurrence_type"]),
      priceRaw: nz(r["price_text"]),
      resident_price_text: nz(r["resident_price_text"]),
      price_from_sgd: toNum(r["price_from_sgd"]),
      price_to_sgd: toNum(r["price_to_sgd"]),
      eventTimeNote: nz(r["event_time_note"]),
    };

    // 시작일·종료일이 둘 다 없는(상시) 항목은 엑셀의 lifecycle_status를 그대로 쓴다 — 값이
    // 아예 비어있을 때만 "진행중"으로 기본값을 채운다. 예전엔 무조건 "진행중"으로 덮어써서
    // "임시휴관" 같은 실제 상태(예: SGA-0105 워킹 네트)가 매번 지워지는 문제가 있었다.
    if (!eventStart && !eventEnd && !flatDetails.operatingStatus) {
      flatDetails.operatingStatus = "진행중";
    }

    byEntityId.set(entityId, {
      entityId,
      recordKind: nz(r["record_kind"]),
      title: titleKo,
      titleEn: nz(r["title_en"]),
      desc: nz(r["summary_ko"]),
      free: nz(r["free_status"]) === "Y",
      loc: nz(r["area"]),
      address: nz(r["address"]),
      emoji: CATEGORY_EMOJI[category] || "🎫",
      eventStart,
      eventEnd,
      details: flatDetails,
    });
  }
  return byEntityId;
}

// ---------------------------------------------------------------------------
// 2) DB 현재 상태 읽기 — 이벤트가 계속 쌓일 걸 감안해 두 단계로 나눠 읽는다.
//    (a) 가벼운 조회: 전체 fun 리스팅의 id/entity_id/종료일만 — "이미 DB에 있었는지"
//        판단(중복 등록 방지)에 필요한 전부이고, 데이터가 몇 년치 쌓여도 가볍다.
//    (b) 무거운 조회(select *): 아직 안 끝났거나 종료일이 없는 것만 — 실제로 diff를
//        떠서 업데이트할 수도 있는 후보만 details까지 전부 끌어온다. 이미 끝난 행사는
//        업데이트 대상이 아니므로(위 isEnded 규칙) 애초에 무거운 조회에 넣을 필요가 없다.
// ---------------------------------------------------------------------------
async function fetchAllEntityMeta(supabase) {
  const data = await fetchAll(() => supabase.from("listings").select("id, event_end, details->>entityId").eq("cat", "fun"));
  const meta = new Map();
  for (const row of data) {
    const entityId = row.entityId;
    if (entityId) meta.set(entityId, { id: row.id, eventEnd: row.event_end });
  }
  return meta;
}

async function fetchActiveDbFunListings(supabase, today) {
  const data = await fetchAll(() => supabase.from("listings").select("*").eq("cat", "fun")
    .or(`event_end.is.null,event_end.gte.${today}`));
  const byEntityId = new Map();
  for (const row of data) {
    const entityId = row.details?.entityId;
    if (entityId) byEntityId.set(entityId, row);
  }
  return byEntityId;
}

// 관리자가 일부러 지운 항목의 entity_id 목록 — 이 목록에 있으면 엑셀에 있어도 절대 다시 등록하지 않는다
// (src/App.jsx의 handleDeleteFunListing이 삭제할 때마다 여기에 기록해둠)
async function fetchDeletedEntityIds(supabase) {
  const { data, error } = await supabase.from("fun_listing_deleted_entities").select("entity_id");
  if (error) throw error;
  return new Set(data.map(r => r.entity_id));
}

// 2026-12-29 사용자 요청: "즐길거리 푸드에 음식점 관련 정보이면 업체검색의 음식점으로" — 기간 한정 행사·할인(EVENT·
// PROMOTION)이 아니라 식당 자체를 소개하는 항목(PLACE·ATTRACTION)은 즐길거리 대신 업체검색(localbiz, bizType=음식점)에
// 올린다. 업체검색에 같은 주소(또는 같은 이름)의 가게가 이미 있으면 새로 올리지 않는다. 어느 쪽이든 그 entity_id는
// fun_listing_deleted_entities에 남겨 다음 실행부터 즐길거리로 다시 올라오지 않게 한다.
function isRestaurantPlace(row) {
  return row.details?.funType === "푸드" && ["PLACE", "ATTRACTION"].includes(row.recordKind) && !row.eventEnd;
}
const normAddr = (a) => (a || "").toLowerCase().replace(/singapore|[^a-z0-9#]/g, "");
async function findExistingBiz(supabase, row) {
  const rows = await fetchAll(() => supabase.from("listings").select("id, title, address").eq("cat", "localbiz"));
  const a = normAddr(row.address), t = (row.title || "").replace(/\s|\(.*?\)/g, "");
  return rows.find((r) => (a && normAddr(r.address) === a) || (t && (r.title || "").replace(/\s|\(.*?\)/g, "") === t)) || null;
}

async function ensureAdminUserId(supabase) {
  const email = process.env.ADMIN_EMAIL;
  if (!email) throw new Error(".env에 ADMIN_EMAIL을 설정해주세요.");
  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const found = data.users.find(u => u.email?.toLowerCase() === email.trim().toLowerCase());
    if (found) return found.id;
    if (data.users.length < 1000) break;
  }
  throw new Error(`관리자 계정을 찾을 수 없습니다: ${email}`);
}

// ---------------------------------------------------------------------------
// 3) 엑셀 행 하나를 DB 행 하나와 비교해 "바뀐 필드만" 담은 패치를 만듦
// ---------------------------------------------------------------------------
function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a || []) === JSON.stringify(b || []);
  // 평범한 객체(jsonb) 필드는 소스마다 키 순서가 다를 수 있어(엑셀 파싱 순서 vs DB 저장 순서)
  // JSON.stringify 비교가 값은 같은데도 "다르다"고 오탐할 수 있다 — 키를 정렬해 비교한다.
  // (scripts/sync-biz-listings.mjs의 openHours 비교 오탐과 같은 클래스의 버그, 2026-09-17)
  if (a && b && typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort());
  }
  return (a ?? null) === (b ?? null);
}

function buildUpdatePatch(excelRow, dbRow) {
  const dbDetails = dbRow.details || {};
  const lockedFields = new Set(dbDetails.adminLockedFields || []);

  const rowPatch = {};
  const detailsPatch = {};

  // 행(컬럼) 레벨 필드
  const rowFieldChecks = [
    ["title", excelRow.title, dbRow.title],
    ["title_en", excelRow.titleEn, dbRow.title_en],
    ["description", excelRow.desc, dbRow.description],
    ["free", excelRow.free, dbRow.free],
    ["loc", excelRow.loc, dbRow.loc],
    ["address", excelRow.address, dbRow.address],
    ["event_start", excelRow.eventStart, dbRow.event_start],
    ["event_end", excelRow.eventEnd, dbRow.event_end],
  ];
  const rowFieldToFlatKey = {
    title: "title", title_en: "titleEn", description: "desc", free: "free",
    loc: "loc", address: "address", event_start: "eventStart", event_end: "eventEnd",
  };
  for (const [col, newVal, oldVal] of rowFieldChecks) {
    const flatKey = rowFieldToFlatKey[col];
    if (lockedFields.has(flatKey)) continue;
    if (newVal !== null && !sameValue(newVal, oldVal)) rowPatch[col] = newVal;
  }

  // 구글/트립어드바이저 평점·리뷰수는 리뷰수가 "이전보다 늘었을 때만" 같이 갱신한다 — 리서치
  // 에이전트가 엉뚱한 장소·동명 행사를 찾아서 실제보다 적은 리뷰수를 엑셀에 적어버리는 경우,
  // 그 값을 그대로 반영하면 리뷰가 쌓여왔는데 갑자기 줄어든 것처럼 퇴행해버린다. 못 찾은
  // 경우(newVal 없음)도 당연히 갱신하지 않는다(2026-09-18 사용자 요청).
  const newReviewCount = excelRow.details.googleReviewCountRef;
  const oldReviewCount = dbDetails.googleReviewCountRef;
  const reviewCountImproved = newReviewCount !== null && newReviewCount !== undefined
    && newReviewCount > (oldReviewCount ?? -1);

  // details(jsonb) 레벨 필드 — 카테고리·파이프라인 관리 필드는 절대 건드리지 않음
  for (const [key, newVal] of Object.entries(excelRow.details)) {
    if (CATEGORY_FIELDS.has(key)) continue;
    if (PIPELINE_MANAGED_FIELDS.has(key)) continue;
    if (lockedFields.has(key)) continue;
    if ((key === "googleRatingRef" || key === "googleReviewCountRef") && !reviewCountImproved) continue;
    if (newVal === null || newVal === undefined) continue;
    const oldVal = dbDetails[key];
    if (!sameValue(newVal, oldVal)) detailsPatch[key] = newVal;
  }

  return { rowPatch, detailsPatch };
}

// ---------------------------------------------------------------------------
// 4) 실행
// ---------------------------------------------------------------------------
async function main() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error(".env에 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY를 설정해주세요.");
  const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

  console.log(`[${new Date().toISOString()}] 즐길거리 마스터 시트 동기화 시작${DRY_RUN ? " (--dry-run)" : ""}`);
  console.log(`  엑셀: ${MASTER_XLSX_PATH}`);

  const excelRows = readMasterSheet();
  console.log(`  엑셀에서 entity_id ${excelRows.size}건 읽음`);

  const today = todayIso();

  const entityMeta = await fetchAllEntityMeta(supabase); // 가벼운 조회 — 전체 이력, 중복등록 방지용
  const activeDbRows = await fetchActiveDbFunListings(supabase, today); // 무거운 조회 — 진행중·예정만
  const deletedEntityIds = await fetchDeletedEntityIds(supabase);
  console.log(`  DB entity_id 전체 ${entityMeta.size}건 (그중 활성/diff 대상 ${activeDbRows.size}건), 관리자 삭제 기록 ${deletedEntityIds.size}건`);

  const log = { insertedCount: 0, updatedCount: 0, skippedEnded: 0, skippedEndedNew: 0, skippedDeleted: 0, skippedUnchanged: 0, inserted: [], updated: [], errors: [] };

  // 종료일이 있으면 종료일 기준, 없고 시작일만 있으면(하루짜리 행사) 시작일 기준, 둘 다 없으면 상시(never ended)
  const isEnded = (eventStart, eventEnd) => {
    if (eventEnd) return eventEnd < today;
    if (eventStart) return eventStart < today;
    return false;
  };

  let adminId = null;
  const needsAdminId = [...excelRows.entries()].some(([id, row]) => !entityMeta.has(id) && !deletedEntityIds.has(id) && !isEnded(row.eventStart, row.eventEnd));
  if (needsAdminId) adminId = await ensureAdminUserId(supabase);

  for (const [entityId, excelRow] of excelRows) {
    // 관리자가 일부러 지운 항목은 이미 지난 행사든 아니든 절대 다시 등록하지 않음
    if (!entityMeta.has(entityId) && deletedEntityIds.has(entityId)) {
      log.skippedDeleted += 1;
      continue;
    }

    if (!entityMeta.has(entityId)) {
      // 이미 끝난 행사는 새로 등록할 필요 없음(시작일만 있는 하루짜리 행사도 포함)
      if (isEnded(excelRow.eventStart, excelRow.eventEnd)) {
        log.skippedEndedNew += 1;
        continue;
      }
      if (isRestaurantPlace(excelRow)) {
        const existing = await findExistingBiz(supabase, excelRow);
        log.movedToBiz = log.movedToBiz || [];
        log.movedToBiz.push({ entityId, title: excelRow.title, existing: existing?.id || null });
        if (!DRY_RUN) {
          if (!existing) {
            const { error } = await supabase.from("listings").insert({
              cat: "localbiz", title: excelRow.title, title_en: excelRow.titleEn, description: excelRow.desc, price: null, free: false,
              loc: excelRow.loc, address: excelRow.address, status: "active", photos: [], emoji: "🍽️", views: 0, likes: 0,
              details: { ...excelRow.details, bizType: "음식점", entityId, movedFromFun: true, sellerNickname: "pija Chef", imageStatus: "미수집" },
              seller_id: adminId,
            });
            if (error) log.errors.push({ entityId, title: excelRow.title, action: "insert-biz", error: error.message });
          }
          await supabase.from("fun_listing_deleted_entities").upsert({ entity_id: entityId }, { onConflict: "entity_id" });
        }
        continue;
      }
      // 신규 항목 — 새로 등록
      const insertRow = {
        cat: "fun",
        title: excelRow.title,
        title_en: excelRow.titleEn,
        description: excelRow.desc,
        price: null,
        free: excelRow.free,
        loc: excelRow.loc,
        address: excelRow.address,
        status: "active",
        photos: [],
        emoji: excelRow.emoji,
        views: 0,
        likes: 0,
        event_start: excelRow.eventStart,
        event_end: excelRow.eventEnd,
        details: { ...excelRow.details, entityId, recordKind: excelRow.recordKind, sellerNickname: "pija Chef", imageStatus: "미수집" },
        seller_id: adminId,
      };
      log.inserted.push({ entityId, title: excelRow.title });
      log.insertedCount += 1;
      if (!DRY_RUN) {
        const { error } = await supabase.from("listings").insert(insertRow);
        if (error) log.errors.push({ entityId, title: excelRow.title, action: "insert", error: error.message });
      }
      continue;
    }

    // 이미 종료된 행사(활성 조회 대상에 없음)는 건드리지 않음 — 무거운 조회를 아예 안 했으므로 여기서 끝
    const dbRow = activeDbRows.get(entityId);
    if (!dbRow) {
      log.skippedEnded += 1;
      continue;
    }

    const { rowPatch, detailsPatch } = buildUpdatePatch(excelRow, dbRow);
    if (Object.keys(rowPatch).length === 0 && Object.keys(detailsPatch).length === 0) {
      log.skippedUnchanged += 1;
      continue;
    }

    log.updated.push({ entityId, title: dbRow.title, changedRowFields: Object.keys(rowPatch), changedDetailsFields: Object.keys(detailsPatch) });
    log.updatedCount += 1;
    if (!DRY_RUN) {
      const mergedDetails = { ...dbRow.details, ...detailsPatch };
      const { error } = await supabase.from("listings").update({ ...rowPatch, details: mergedDetails }).eq("id", dbRow.id);
      if (error) log.errors.push({ entityId, title: dbRow.title, action: "update", error: error.message });
    }
  }

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const logPath = join(OUTPUT_DIR, `sync-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(logPath, JSON.stringify(log, null, 2), "utf-8");

  // "지도로 내 주변" 필터용 좌표 — 새로 등록됐거나 아직 좌표가 없는 항목만 채운다.
  if (!DRY_RUN) await geocodeFunListings(supabase);

  console.log(`\n완료: 신규 ${log.insertedCount}건, 수정 ${log.updatedCount}건, 이미 종료되어 건너뜀 ${log.skippedEnded}건, 종료된 신규 항목이라 등록 안 함 ${log.skippedEndedNew}건, 관리자가 삭제해서 건너뜀 ${log.skippedDeleted}건, 변경없음 ${log.skippedUnchanged}건`);
  if (log.errors.length > 0) console.log(`  오류 ${log.errors.length}건 — 로그 파일 확인: ${logPath}`);
  console.log(`  로그: ${logPath}`);
}

main().catch(err => {
  console.error("동기화 실패:", err);
  process.exit(1);
});
