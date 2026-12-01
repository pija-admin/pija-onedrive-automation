// 즐길거리·업체검색 리스팅의 한국어 안내 칸을 영어로 — 앱 영어 화면이 details.en[칸]을 쓴다(2026-12-02 사용자 요청:
// "영어로 바꿨을 때 업체·즐길거리 설명도 완벽히 영어로, DB에 영어로 넣어두는 게 편하면 그렇게").
//
// 저장 형태: details.en = { 칸: 영어 }, details.enSrc = { 칸: 번역한 한국어 원문 } — 원문이 바뀌면(enSrc와 다르면) 다시 번역.
// 같은 한국어 문구는 여러 리스팅에 반복되므로(예: "사전 예약 필요") DB에 이미 있는 번역 쌍을 사전처럼 재사용한다.
// 영어 설명(descEn)이 없는 리스팅은 description(한국어 요약)도 번역해 details.descEn에 넣는다.
//
//   node sync/scripts/translate-en.mjs collect [--out work/to-translate.json] [--limit 400]
//       → 아직 번역이 없는 한국어 문구 목록 [{ko, field, cat}] (많이 쓰이는 문구부터)
//   node sync/scripts/translate-en.mjs apply [--in work/translated.json] [--dry-run]
//       → {한국어: 영어} 파일을 사전에 더해서 모든 리스팅의 details.en/enSrc(+descEn)를 채움
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

export const EN_FIELDS = {
  fun: ["priceRaw", "reservationNote", "accessNote", "travelerTip", "rainNote", "wheelchairNote", "strollerNote",
    "recommendedTime", "eventTimeNote", "attrSubcategory", "attrCategory", "hoursNote", "mrt", "organizer"],
  localbiz: ["subcategoryFree", "signatureItems", "priceRange", "hoursNote", "tagline"],
};
const KO = /[가-힣]/;
const arg = (name, def) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : def);
const MODE = process.argv[2];
const DRY = process.argv.includes("--dry-run");

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function fetchRows() {
  const rows = [];
  for (const cat of ["fun", "localbiz"]) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from("listings").select("id, cat, loc, description, details").eq("cat", cat).eq("status", "active").range(from, from + 999);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 1000) break;
    }
  }
  return rows;
}

// 한 리스팅에서 번역할 (칸, 한국어) 목록
function sourcesOf(r) {
  const d = r.details || {};
  const out = [];
  for (const f of EN_FIELDS[r.cat] || []) {
    const v = d[f];
    if (typeof v === "string" && KO.test(v)) out.push([f, v.trim()]);
  }
  // 영어 설명이 없거나 한국어가 섞여 있으면 description을 번역해 descEn으로
  // 지역(listings.loc 컬럼)과 검색 태그(searchTagsArr 배열 — 태그마다 따로 번역)도 영어로(2026-12-02: 영어 검색용)
  if (typeof r.loc === "string" && KO.test(r.loc)) out.push(["loc", r.loc.trim()]);
  if (Array.isArray(d.searchTagsArr)) d.searchTagsArr.forEach((t) => { if (typeof t === "string" && KO.test(t)) out.push(["__tag", t.trim()]); });
  // (우리가 번역해 넣은 descEn — en.__desc와 같은 값 — 은 원문이 바뀌면 다시 번역되도록 계속 추적.
  //  엑셀 summary_en 등 다른 곳에서 온 영어 설명은 건드리지 않는다)
  const descEn = d.descEn;
  if (r.description && KO.test(r.description) && (!descEn || KO.test(descEn) || (d.en?.__desc && d.en.__desc === descEn))) out.push(["__desc", r.description.trim()]);
  return out;
}

function buildDict(rows) {
  const dict = new Map();
  for (const r of rows) {
    const en = r.details?.en || {}, src = r.details?.enSrc || {};
    for (const [f, ko] of Object.entries(src)) {
      if (f === "searchTagsArr") {
        const kos = String(ko).split("|"), ens = Array.isArray(en.searchTagsArr) ? en.searchTagsArr : [];
        if (kos.length === ens.length) kos.forEach((k, i) => { if (k && ens[i] && !KO.test(ens[i])) dict.set(k, ens[i]); });
        continue;
      }
      const e = en[f];
      if (ko && typeof e === "string" && e && !KO.test(e)) dict.set(ko, e);
    }
  }
  return dict;
}

async function collect() {
  const rows = await fetchRows();
  const dict = buildDict(rows);
  const need = new Map(); // ko -> { field, cat, n }
  for (const r of rows) for (const [f, ko] of sourcesOf(r)) {
    if (dict.has(ko)) continue;
    const cur = need.get(ko) || { ko, field: f, cat: r.cat, n: 0 };
    cur.n += 1;
    need.set(ko, cur);
  }
  const limit = Number(arg("--limit", "400"));
  const list = [...need.values()].sort((a, b) => b.n - a.n).slice(0, limit).map(({ ko, field, cat }) => ({ ko, field, cat }));
  writeFileSync(arg("--out", "work/to-translate.json"), JSON.stringify(list, null, 1), "utf-8");
  console.log(`번역 필요 문구 ${need.size}개 중 ${list.length}개 → ${arg("--out", "work/to-translate.json")} (사전 ${dict.size}쌍)`);
}

async function apply() {
  const rows = await fetchRows();
  const dict = buildDict(rows);
  const inPath = arg("--in", "work/translated.json");
  if (existsSync(inPath)) {
    const add = JSON.parse(readFileSync(inPath, "utf-8"));
    let n = 0;
    for (const [ko, en] of Object.entries(add)) if (typeof en === "string" && en.trim() && !KO.test(en)) { dict.set(ko.trim(), en.trim()); n += 1; }
    console.log(`새 번역 ${n}쌍 추가`);
  }
  let updated = 0;
  for (const r of rows) {
    const d = r.details || {};
    const en = {}, enSrc = {};
    let descEn = d.descEn;
    for (const [f, ko] of sourcesOf(r)) {
      if (f === "__tag") continue; // 태그는 아래에서 배열 통째로
      const e = dict.get(ko);
      if (!e) continue;
      enSrc[f] = ko;
      en[f] = e;
      if (f === "__desc") descEn = e;
    }
    // 태그: 전부(한글 아닌 태그는 그대로) 영어로 바꿀 수 있을 때만 en.searchTagsArr
    if (Array.isArray(d.searchTagsArr) && d.searchTagsArr.some((t) => typeof t === "string" && KO.test(t))) {
      const tags = d.searchTagsArr.map((t) => (typeof t === "string" && KO.test(t) ? dict.get(t.trim()) : t));
      if (tags.every(Boolean)) { en.searchTagsArr = tags; enSrc.searchTagsArr = d.searchTagsArr.map((t) => String(t).trim()).join("|"); }
    }
    const same = JSON.stringify(en) === JSON.stringify(d.en || {}) && JSON.stringify(enSrc) === JSON.stringify(d.enSrc || {}) && descEn === d.descEn;
    if (same) continue;
    updated += 1;
    if (DRY) continue;
    // 다른 스크립트가 그 사이에 바꾼 details를 덮지 않게 최신 값을 다시 읽어 합친다
    const { data: cur, error: e1 } = await supabase.from("listings").select("details").eq("id", r.id).single();
    if (e1) { console.warn("읽기 실패", r.id, e1.message); continue; }
    const next = { ...(cur.details || {}), en, enSrc };
    if (descEn) next.descEn = descEn;
    const { error } = await supabase.from("listings").update({ details: next }).eq("id", r.id);
    if (error) console.warn("저장 실패", r.id, error.message);
  }
  console.log(`영어 칸 갱신 ${updated}건${DRY ? " (dry-run)" : ""}`);
}

if (MODE === "collect") await collect();
else if (MODE === "apply") await apply();
else { console.error("사용: translate-en.mjs collect|apply"); process.exit(1); }
