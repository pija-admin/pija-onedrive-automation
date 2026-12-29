// 즐길거리(cat="fun")에 좌표(details.lat/lng)를 채운다 — "지도로 내 주변" 필터용(2026-11-15 사용자 요청:
// "즐길거리 필터에서 전체권역을 지도로 내 주변으로 바꿔줘"). 좌표가 없는 활성 항목만 대상.
// sync-fun-listings.mjs가 동기화 끝에 이 함수를 불러 새로 등록된 항목도 자동으로 채운다.
//   node scripts/geocode-fun-listings.mjs --dry-run
//   node scripts/geocode-fun-listings.mjs
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import { fileURLToPath } from "node:url";
import { geocodeSg } from "./lib/geocode-sg.mjs";
import { fetchAll } from "./lib/fetch-all.mjs";

export async function geocodeFunListings(supabase, { dryRun = false, log = console.log } = {}) {
  const data = await fetchAll(() => supabase.from("listings").select("id, title, address, details").eq("cat", "fun").eq("status", "active"));
  const targets = data.filter(r => r.details?.lat == null && (r.address || r.title));
  let filled = 0, missed = 0;
  for (const r of targets) {
    const c = await geocodeSg(r.address, r.details?.titleEn || r.title);
    if (!c) { missed++; continue; }
    filled++;
    if (dryRun) continue;
    const { error: e } = await supabase.from("listings").update({ details: { ...r.details, lat: c.lat, lng: c.lng } }).eq("id", r.id);
    if (e) log(`  ⚠ ${r.details?.entityId || r.id} 좌표 저장 실패: ${e.message}`);
  }
  log(`  즐길거리 좌표: 대상 ${targets.length}건 중 ${filled}건 채움, ${missed}건 위치 특정 불가(온라인·전역 등)`);
  return { targets: targets.length, filled, missed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  await geocodeFunListings(supabase, { dryRun: process.argv.includes("--dry-run") });
}
