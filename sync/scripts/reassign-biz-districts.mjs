// 업체검색 권역(loc)을 재분류한다.
//   - 1순위: 좌표(details.lat/lng) 역지오코딩(Photon) → 싱가포르 플래닝 에어리어(부킷판장·베독 등)
//   - 2순위: 주소 우편번호 앞 2자리 → 표준 우편 구역(D01~D28) 그룹
//   - 한국/말레이시아 등 주소면 "해외", 주소 자체가 없으면 "온라인·방문서비스"
//
//   node scripts/reassign-biz-districts.mjs --dry-run
//   node scripts/reassign-biz-districts.mjs

import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { SG_AREA_KO, districtFromPostal, BIZ_DISTRICT_ONLINE, BIZ_DISTRICT_OVERSEAS, BIZ_DISTRICT_JB } from "../src/constants/bizDistricts.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(__dirname, "sync-output");
const REV_CACHE = join(CACHE_DIR, "biz-reverse-area.json");
const DRY_RUN = process.argv.includes("--dry-run");

import { geocodeSg, JOHOR_RE } from "./lib/geocode-sg.mjs";
const OVERSEAS_RE = /korea|서울|부산|반포|강남|malaysia|johor|iskandar|kuala lumpur|jakarta|indonesia|vietnam|hanoi|bangkok|thailand|manila|tokyo|osaka|japan|shanghai/i;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let revCache = existsSync(REV_CACHE) ? JSON.parse(readFileSync(REV_CACHE, "utf-8")) : {};
const saveCache = () => { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(REV_CACHE, JSON.stringify(revCache, null, 2)); };

// 좌표 -> { area(영문 플래닝에어리어), postcode }
async function reverse(lat, lng) {
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (key in revCache) return revCache[key];
  let out = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&lang=en`, { headers: { "User-Agent": "pija-automation/1.0" }, signal: AbortSignal.timeout(15000) });
      if (res.status === 429 || res.status >= 500) { await sleep(3000 * (attempt + 1)); continue; }
      const j = await res.json();
      const p = j.features?.[0]?.properties || {};
      out = { area: p.district || null, postcode: p.postcode || null };
      break;
    } catch { await sleep(2000 * (attempt + 1)); }
  }
  revCache[key] = out;
  saveCache();
  return out;
}

async function main() {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } });
  console.log(`[${new Date().toISOString()}] 업체 권역 재분류(플래닝에어리어)${DRY_RUN ? " (--dry-run)" : ""}`);

  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("listings").select("id, title, loc, address, details").eq("cat", "localbiz").range(from, from + 999);
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) break;
  }
  console.log(`  대상 ${all.length}개`);

  let geocoded = 0, jb = 0;
  let changed = 0, byArea = 0, byPostal = 0, online = 0, overseas = 0, unknown = 0, done = 0;
  const counts = {};
  const unmappedAreas = {};
  for (const row of all) {
    done++;
    const addr = (row.address || "").trim();
    let next = null;
    // 좌표가 없는 업체는 주소로 좌표를 채운다(싱가포르·조호) — 앱 지도에 핀으로 보이게(2026-12-06)
    if (addr && row.details?.lat == null && !/^online|virtual|islandwide/i.test(addr)) {
      const g = await geocodeSg(addr, row.details?.titleEn || row.title);
      if (g) {
        row.details = { ...(row.details || {}), lat: g.lat, lng: g.lng };
        if (!DRY_RUN) { const { error } = await supabase.from("listings").update({ details: row.details }).eq("id", row.id); if (error) console.warn(`  ⚠ 좌표 저장 실패 ${row.id}: ${error.message}`); }
        geocoded++;
      }
    }
    const c = (row.details?.lat > 1.15 && row.details?.lat < 1.48 && row.details?.lng > 103.5 && row.details?.lng < 104.2) ? row.details : null;

    if (!addr && !c) { next = BIZ_DISTRICT_ONLINE; online++; }
    else if (addr && JOHOR_RE.test(addr) && !/singapore|bS?\d{6}b/i.test(addr) && !/korea|서울|kuala lumpur|penang|melaka|malacca/i.test(addr)) { next = BIZ_DISTRICT_JB; jb++; }
    else if (addr && OVERSEAS_RE.test(addr) && !/singapore|\bS?\d{6}\b/i.test(addr)) { next = BIZ_DISTRICT_OVERSEAS; overseas++; }
    else {
      if (c) {
        const rev = await reverse(c.lat, c.lng);
        if (done % 25 === 0) console.log(`  진행 ${done}/${all.length} (area ${byArea}, postal ${byPostal})`);
        if (rev?.area) {
          if (SG_AREA_KO[rev.area]) { next = SG_AREA_KO[rev.area]; byArea++; }
          else { unmappedAreas[rev.area] = (unmappedAreas[rev.area] || 0) + 1; }
        }
        if (!next && rev?.postcode) { next = districtFromPostal(rev.postcode); if (next) byPostal++; }
      }
      if (!next && addr) { next = districtFromPostal(addr); if (next) byPostal++; }
    }
    if (!next) { unknown++; next = row.loc; }

    counts[next] = (counts[next] || 0) + 1;
    if (next === row.loc) continue;
    changed++;
    if (DRY_RUN) { if (changed <= 40) console.log(`  ${row.details?.entityId || row.id} ${row.title}: "${row.loc}" -> "${next}"`); continue; }
    const { error } = await supabase.from("listings").update({ loc: next }).eq("id", row.id);
    if (error) console.warn(`  ⚠ ${row.details?.entityId || row.id} 업데이트 실패:`, error.message);
  }

  console.log(`\n권역 분포:`);
  for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${v}`);
  if (Object.keys(unmappedAreas).length) { console.log(`\n매핑 안 된 플래닝에어리어(SG_AREA_KO에 추가 필요):`); console.log(unmappedAreas); }
  console.log(`\n완료: 변경 ${changed}개 (에어리어 ${byArea} · 우편구역 ${byPostal} · 온라인 ${online} · 조호 ${jb} · 해외 ${overseas} · 미상 ${unknown} · 좌표 새로 채움 ${geocoded})`);
}

main().catch(e => { console.error(e); process.exit(1); });
