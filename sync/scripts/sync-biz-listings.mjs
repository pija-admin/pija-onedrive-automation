// 업체검색(cat="localbiz") 마스터 스프레드시트 → Supabase 자동 동기화 스크립트.
// sync-fun-listings.mjs(즐길거리)와 같은 패턴 — 엑셀을 읽어 entity_id 기준으로 DB와 비교하고,
// 신규는 등록, 기존은 바뀐 필드만 업데이트한다. 업체는 이벤트처럼 "종료일"이 없어 이미
// 끝났는지 판단하는 로직이 없다는 점, lifecycle_status(영업중/폐업 등)가 있다는 점,
// publish_status=보류인 행은 아직 게시하지 않는다는 점이 즐길거리와 다르다.
//
// 사용법:
//   node scripts/sync-biz-listings.mjs --dry-run   → 실제로 아무것도 바꾸지 않고 무엇을 할지만 로그로 출력
//   node scripts/sync-biz-listings.mjs             → 실제로 Supabase에 반영

import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import XLSX from "xlsx";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fetchAll } from "./lib/fetch-all.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "sync-output");
const DRY_RUN = process.argv.includes("--dry-run");

const MASTER_XLSX_PATH =
  process.env.BIZ_MASTER_WORKBOOK_PATH ||
  "work/wb.xlsx";
const SHEET_NAME = "02_업체검색마스터";

// 관리자가 PIJA 앱에서 직접 손댈 수 있는 필드가 아직 없어서(업체 자체 수정화면 미구현) 지금은
// 잠금 필드가 실질적으로 항상 비어있지만, 나중에 생기면 fun과 같은 방식(details.adminLockedFields)으로
// 바로 존중되도록 buildUpdatePatch에 이미 반영해뒀다.

function nz(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" && Number.isNaN(v)) return null;
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  return v;
}
const DAYS_KO = ["월", "화", "수", "목", "금", "토", "일"];
// "월 11:00-22:00; 화 ..." -> { 월:"11:00-22:00", ... } — 앱의 요일별 영업시간 표 + 오늘 하이라이트용.
// README 9-1은 "월-토 11:00-22:00"처럼 같은 시간대 요일을 범위로 묶는 표기도 허용하는데,
// 이 함수가 단일 요일 절만 파싱해서 범위 표기가 들어오면 openHours가 깨졌다(예: "월-토 09:00-23:00"이
// { 월: "토 09:00-23:00" }로 잘못 파싱됨 — 2026-09-23 Cafe Kreams(SGB-1248) 등록 중 발견).
// 범위 절이면 시작~끝 요일 사이를 DAYS_KO 순서대로 전개해서 각 요일에 같은 시간을 채운다.
function parseOpenHours(hoursNote) {
  if (!hoursNote) return null;
  const out = {};
  for (const clause of String(hoursNote).split(";")) {
    const trimmed = clause.trim();
    const range = trimmed.match(/^([월화수목금토일])\s*-\s*([월화수목금토일])\s*[:·)]?\s*(.+)$/);
    if (range && DAYS_KO.includes(range[1]) && DAYS_KO.includes(range[2])) {
      const startIdx = DAYS_KO.indexOf(range[1]);
      const endIdx = DAYS_KO.indexOf(range[2]);
      const value = range[3].trim();
      if (startIdx <= endIdx) {
        for (let i = startIdx; i <= endIdx; i++) out[DAYS_KO[i]] = value;
      }
      continue;
    }
    const m = trimmed.match(/^([월화수목금토일])\s*[:·)\-]?\s*(.+)$/);
    if (m && DAYS_KO.includes(m[1])) out[m[1]] = m[2].trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}
const isUrl = (v) => typeof v === "string" && /^https?:\/\//.test(v.trim());
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// 1) 엑셀 읽기 → entity_id 기준 맵. publish_status=게시인 행만 대상으로 한다(README 12번 —
//    보류인 행은 아직 필수값 미비/영업여부 미확인이라 게시하지 않음).
// ---------------------------------------------------------------------------
function readMasterSheet() {
  const wb = XLSX.readFile(MASTER_XLSX_PATH, { cellDates: true });
  const sheet = wb.Sheets[SHEET_NAME];
  if (!sheet) throw new Error(`시트 "${SHEET_NAME}"를 찾을 수 없습니다. 파일: ${MASTER_XLSX_PATH}`);
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null });

  const byEntityId = new Map();
  let skippedNotPublished = 0;
  for (const r of rows) {
    const entityId = nz(r["entity_id"]);
    if (!entityId) continue;
    if (nz(r["publish_status"]) !== "게시") { skippedNotPublished += 1; continue; }

    const flatDetails = {
      bizType: nz(r["category"]),
      subcategoryFree: nz(r["subcategory_free"]),
      tagline: nz(r["tagline_ko"]),
      taglineEn: nz(r["tagline_en"]),
      // 앱 영어 화면 설명 — 예전엔 업체 동기화가 summary_en을 안 넣어서 새 업체는 영어 설명이 비었다(2026-12-02).
      descEn: nz(r["summary_en"]),
      building: nz(r["building"]),
      mrt: nz(r["nearest_mrt"]),
      phone: nz(r["phone"]),
      website: nz(r["website"]),
      instagram: nz(r["instagram"]),
      mapsSearchUrl: nz(r["google_maps_url"]),
      hoursNote: nz(r["operating_hours"]),
      openHours: parseOpenHours(nz(r["operating_hours"])),
      priceRange: nz(r["price_range"]),
      signatureItems: nz(r["signature_items"]),
      operatingStatus: nz(r["lifecycle_status"]),
      reviewSite: nz(r["review_site"]) || "google",
      googleRatingRef: nz(r["google_rating_ref"]),
      googleReviewCountRef: nz(r["google_review_count_ref"]),
      // google_review_url 컬럼은 URL이 아니라 라벨("Google 리뷰 보기")이라 안 넣는다 —
      // 앱은 googleReviewUrl이 없으면 mapsSearchUrl로 폴백한다.
      googleReviewUrl: isUrl(nz(r["google_review_url"])) ? nz(r["google_review_url"]) : null,
      infoConfidence: nz(r["info_confidence"]),
      lastConfirmed: nz(r["last_verified"]),
      reviewNotes: nz(r["review_notes"]),
      sourceUrls: nz(r["source_urls"]),
      // PIJA 내부 관계값 — 자동화가 채우지 않고 항상 기본값(README 8번). 이미 DB에 있는 값을
      // 실수로 덮어쓰지 않도록 buildUpdatePatch에서 신규 등록시에만 쓴다.
      semoPartner: false,
      bookable: false,
    };

    // title_en이 title_ko랑 사실상 같은 문자열이면(자동화가 진짜 영어명을 못 찾아서 한글명을
    // 그대로 복사해 넣은 경우가 실제로 463곳이나 있었다) 영어명이 없는 걸로 취급한다 — 안
    // 그러면 앱 화면에서 "업체명 (업체명)"처럼 중복 표시된다.
    const titleKo = nz(r["title_ko"]);
    const titleEnRaw = nz(r["title_en"]);
    const normCmp = (s) => (s || "").replace(/\s+/g, "").toLowerCase();
    const titleEn = (titleEnRaw && normCmp(titleEnRaw) !== normCmp(titleKo)) ? titleEnRaw : null;

    byEntityId.set(entityId, {
      entityId,
      title: titleKo,
      titleEn,
      desc: nz(r["summary_ko"]),
      loc: nz(r["area"]),
      address: nz(r["address"]),
      emoji: nz(r["emoji"]) || "🏪",
      details: flatDetails,
    });
  }
  return { byEntityId, skippedNotPublished };
}

// ---------------------------------------------------------------------------
// 1-b) "05_메뉴" 시트 → entity_id별 details.menu 배열. 예전엔 이 시트를 일회성 스크립트로만
//      올려서, 동기화로 새로 등록된 업체는 시트에 메뉴가 있어도 앱엔 메뉴가 안 보였다
//      (2026-11-14 "업체검색에서 메뉴가 나왔었는데 왜 메뉴가 안나와?").
// ---------------------------------------------------------------------------
const MENU_SHEET_NAME = "05_메뉴";
// 리서치 에이전트가 desc_ko에 남기는 수집 메모 — 손님에게 보일 설명이 아니라서 지운다.
// 앞에 붙은 실제 정보("100g 기준", "2인분; 순한맛·매운맛", "리필 가능")는 남긴다.
const MENU_NOTE_PATTERNS = [
  /\s*공개된 메뉴·가격만 수집\.\s*미확인 가격은 공란\.?/g,
  /\s*공식 공통 메뉴 PDF 기준\.\s*지점별 판매 여부·가격 차이 추가 확인 필요\.?/g,
  /\s*배달앱 또는 기사에 공개된 항목만 수집\.\s*배달 가격은 매장 가격과 다를 수 있음\.?/g,
  /\s*공식 홈페이지에 소개된 [^.]*만 수집\.\s*지점별 상세 가격·전 메뉴 미확인\.?/g,
];
function cleanMenuDesc(v) {
  let t = nz(v);
  if (!t) return "";
  for (const re of MENU_NOTE_PATTERNS) t = t.replace(re, "");
  t = t.replace(/(^|;\s*)가격부터$/, "$1최저가 기준").trim().replace(/[;\s]+$/, "");
  return t;
}
const MENU_DESC_EN = { "최저가 기준": "Starting price", "리필 가능": "Refillable" };
const isOurPhotoUrl =(v) => typeof v === "string" && /^https:\/\//.test(v.trim());

function readMenuSheet() {
  const wb = XLSX.readFile(MASTER_XLSX_PATH, { cellDates: true });
  const sheet = wb.Sheets[MENU_SHEET_NAME];
  if (!sheet) return new Map();
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null });
  const byEntityId = new Map();
  for (const r of rows) {
    const entityId = nz(r["entity_id"]);
    const name = nz(r["menu_name_ko"]);
    if (!entityId || !name) continue;
    const price = typeof r["price_sgd"] === "number" ? r["price_sgd"] : (nz(r["price_sgd"]) ?? null);
    const item = {
      menuId: nz(r["menu_id"]) || "",
      name,
      nameEn: nz(r["menu_name_en"]) || "",
      price,
      desc: cleanMenuDesc(r["desc_ko"]),
      descEn: nz(r["desc_en"]) || MENU_DESC_EN[cleanMenuDesc(r["desc_ko"])] || "",
      photo: isOurPhotoUrl(r["photo_url"]) ? r["photo_url"].trim() : "",
      popular: String(nz(r["is_signature"]) || "").toUpperCase() === "Y",
      category: nz(r["menu_category_ko"]) || "",
      categoryEn: nz(r["menu_category_en"]) || "",
    };
    if (!byEntityId.has(entityId)) byEntityId.set(entityId, []);
    byEntityId.get(entityId).push(item);
  }
  for (const list of byEntityId.values()) list.sort((a, b) => a.menuId.localeCompare(b.menuId, undefined, { numeric: true }));
  // menuId는 정렬용으로만 쓰고 앱 데이터엔 넣지 않는다(앱 메뉴 항목 형식과 동일하게).
  return new Map([...byEntityId].map(([k, list]) => [k, list.map(({ menuId, ...m }) => m)]));
}

// 시트 메뉴를 DB에 넣어도 되는지 — 앱에서 직접 고친 메뉴(adminLockedFields에 "menu")나, 시트 밖에서
// 따로 올린 메뉴(카페 크림스 134개처럼 시트보다 상세한 업로드)는 절대 덮어쓰지 않는다. 비어 있거나
// 예전에 이 동기화가 넣은 메뉴(menuSource="sheet")일 때만 시트 값으로 맞춘다.
function menuPatchFor(sheetMenu, dbDetails) {
  if (!sheetMenu || sheetMenu.length === 0) return null;
  if ((dbDetails.adminLockedFields || []).includes("menu")) return null;
  const dbMenu = Array.isArray(dbDetails.menu) ? dbDetails.menu : [];
  if (dbMenu.length > 0 && dbDetails.menuSource !== "sheet") return null;
  // jsonb는 저장할 때 키 순서를 바꾸므로 항목마다 키를 정렬해서 비교한다(안 그러면 매번 "변경"으로 잡힘).
  const norm = (list) => JSON.stringify(list.map(m => Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)))));
  if (dbDetails.menuSource === "sheet" && norm(dbMenu) === norm(sheetMenu)) return null;
  return { menu: sheetMenu, menuSource: "sheet" };
}

// ---------------------------------------------------------------------------
// 2) DB 현재 상태 읽기 — 업체는 종료 개념이 없으니 fun처럼 가볍게/무겁게 나눌 필요 없이 한 번에.
// ---------------------------------------------------------------------------
async function fetchDbBizListings(supabase) {
  const data = await fetchAll(() => supabase.from("listings").select("*").eq("cat", "localbiz"));
  const byEntityId = new Map();
  for (const row of data) {
    const entityId = row.details?.entityId;
    if (entityId) byEntityId.set(entityId, row);
  }
  return byEntityId;
}

async function fetchDeletedEntityIds(supabase) {
  const { data, error } = await supabase.from("biz_listing_deleted_entities").select("entity_id");
  if (error) {
    // 테이블이 아직 없으면(biz-listing-deleted-entities.sql 미실행) 첫 실행은 그냥 진행하되,
    // 앞으로 관리자가 지운 업체를 되살릴 수 있으니 눈에 띄게 경고만 남긴다. PostgREST는 직접
    // psql 에러코드(42P01)가 아니라 자체 코드(PGRST205, 스키마 캐시에 없음)로 감싸서 준다.
    if (error.code === "42P01" || error.code === "PGRST205") {
      console.warn("  ⚠ biz_listing_deleted_entities 테이블이 아직 없어요 — biz-listing-deleted-entities.sql을 먼저 실행하세요. 이번 실행은 삭제 기록 없이 진행합니다.");
      return new Set();
    }
    throw error;
  }
  return new Set(data.map(r => r.entity_id));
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
  // openHours처럼 평범한 객체(jsonb)는 키 순서가 소스마다 다를 수 있어(엑셀 파싱 순서 vs DB
  // 저장 순서) JSON.stringify 비교가 값은 같은데도 "다르다"고 오탐한다 — 키를 정렬해 비교한다.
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

  const rowFieldChecks = [
    ["title", excelRow.title, dbRow.title, "title"],
    ["title_en", excelRow.titleEn, dbRow.title_en, "titleEn"],
    ["description", excelRow.desc, dbRow.description, "desc"],
    // loc(권역)는 엑셀 area가 아니라 주소 지오코딩으로 재분류한다(scripts/reassign-biz-districts.mjs).
    // 여기서 엑셀 area로 덮어쓰면 재분류 결과가 날아가므로 업데이트 대상에서 제외.
    ["address", excelRow.address, dbRow.address, "address"],
    ["emoji", excelRow.emoji, dbRow.emoji, "emoji"],
  ];
  for (const [col, newVal, oldVal, flatKey] of rowFieldChecks) {
    if (lockedFields.has(flatKey)) continue;
    if (newVal !== null && !sameValue(newVal, oldVal)) rowPatch[col] = newVal;
  }

  // 구글/트립어드바이저 평점·리뷰수는 리뷰수가 "이전보다 늘었을 때만" 같이 갱신한다 — 리서치
  // 에이전트가 엉뚱한 지점·동명업체를 찾아서 실제보다 적은 리뷰수를 엑셀에 적어버리는 경우,
  // 그 값을 그대로 반영하면 리뷰가 쌓여왔는데 갑자기 줄어든 것처럼 퇴행해버린다. 못 찾은
  // 경우(newVal 없음)도 당연히 갱신하지 않는다(2026-09-18 사용자 요청).
  const newReviewCount = excelRow.details.googleReviewCountRef;
  const oldReviewCount = dbDetails.googleReviewCountRef;
  const reviewCountImproved = newReviewCount !== null && newReviewCount !== undefined
    && newReviewCount > (oldReviewCount ?? -1);

  // details(jsonb) — menu/semoPartner/bookable/bizTier/rating/reviewCount/photos처럼 자동화가
  // 아예 다루지 않는(README 7·8번) 필드는 excelRow.details에 애초에 없으므로 자동으로 보존된다.
  for (const [key, newVal] of Object.entries(excelRow.details)) {
    if (lockedFields.has(key)) continue;
    // 운영자·사장님이 설명을 직접 고친 업체(desc 잠금)는 영어 설명도 덮어쓰지 않는다
    if (key === "descEn" && (lockedFields.has("desc") || lockedFields.has("descEn"))) continue;
    if (key === "semoPartner" || key === "bookable") continue; // 신규 등록시에만 기본값 사용, 기존 값은 절대 덮어쓰지 않음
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

  console.log(`[${new Date().toISOString()}] 업체검색 마스터 시트 동기화 시작${DRY_RUN ? " (--dry-run)" : ""}`);
  console.log(`  엑셀: ${MASTER_XLSX_PATH}`);

  const { byEntityId: excelRows, skippedNotPublished } = readMasterSheet();
  console.log(`  엑셀에서 게시대상 entity_id ${excelRows.size}건 읽음 (보류 상태라 건너뜀 ${skippedNotPublished}건)`);
  const menusByEntityId = readMenuSheet();
  console.log(`  ${MENU_SHEET_NAME} 시트: 업체 ${menusByEntityId.size}곳의 메뉴`);

  const dbRows = await fetchDbBizListings(supabase);
  const deletedEntityIds = await fetchDeletedEntityIds(supabase);
  console.log(`  DB entity_id ${dbRows.size}건, 관리자 삭제 기록 ${deletedEntityIds.size}건`);

  const log = { insertedCount: 0, updatedCount: 0, menuSyncedCount: 0, skippedDeleted: 0, skippedUnchanged: 0, inserted: [], updated: [], errors: [] };

  let adminId = null;
  const needsAdminId = [...excelRows.entries()].some(([id]) => !dbRows.has(id) && !deletedEntityIds.has(id));
  if (needsAdminId) adminId = await ensureAdminUserId(supabase);

  for (const [entityId, excelRow] of excelRows) {
    if (!dbRows.has(entityId) && deletedEntityIds.has(entityId)) {
      log.skippedDeleted += 1;
      continue;
    }

    if (!dbRows.has(entityId)) {
      const insertRow = {
        cat: "localbiz",
        title: excelRow.title,
        title_en: excelRow.titleEn,
        description: excelRow.desc,
        price: null,
        free: false,
        loc: excelRow.loc, // 임시 값 — 삽입 후 scripts/reassign-biz-districts.mjs로 주소 기반 재분류
        address: excelRow.address,
        status: "active",
        photos: [],
        emoji: excelRow.emoji,
        views: 0,
        likes: 0,
        details: {
          ...excelRow.details, entityId, sellerNickname: "pija Chef", semoPartner: false, bookable: false,
          ...(menusByEntityId.get(entityId)?.length ? { menu: menusByEntityId.get(entityId), menuSource: "sheet" } : { menu: [] }),
        },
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

    const dbRow = dbRows.get(entityId);
    const { rowPatch, detailsPatch } = buildUpdatePatch(excelRow, dbRow);
    const menuPatch = menuPatchFor(menusByEntityId.get(entityId), dbRow.details || {});
    if (menuPatch) { Object.assign(detailsPatch, menuPatch); log.menuSyncedCount += 1; }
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
  const logPath = join(OUTPUT_DIR, `biz-sync-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(logPath, JSON.stringify(log, null, 2), "utf-8");

  console.log(`\n완료: 신규 ${log.insertedCount}건, 수정 ${log.updatedCount}건(그중 메뉴 반영 ${log.menuSyncedCount}건), 관리자가 삭제해서 건너뜀 ${log.skippedDeleted}건, 변경없음 ${log.skippedUnchanged}건`);
  if (log.errors.length > 0) console.log(`  오류 ${log.errors.length}건 — 로그 파일 확인: ${logPath}`);
  console.log(`  로그: ${logPath}`);
}

main().catch(err => {
  console.error("동기화 실패:", err);
  process.exit(1);
});
