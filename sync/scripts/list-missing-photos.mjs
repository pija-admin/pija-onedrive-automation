// 앱 DB(Supabase)에서 사진이 없는 게시 중 리스팅을 뽑아 work/no-photo.json으로 남긴다 — Claude 단계가 이 목록을 보고
// 사진 후보(work/photos.json)를 찾고, upload-photos.mjs가 올린다(2026-11-30 사용자 요청: "DB에 올릴 땐 꼭 사진도").
//   node sync/scripts/list-missing-photos.mjs --cat fun|localbiz [--limit 60]
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import { writeFileSync } from "node:fs";

const CAT = process.argv[process.argv.indexOf("--cat") + 1];
const LIMIT = Number(process.argv.includes("--limit") ? process.argv[process.argv.indexOf("--limit") + 1] : 60);
const OUT = process.env.NO_PHOTO_OUT || "work/no-photo.json";

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const today = new Date().toISOString().slice(0, 10);
const rows = [];
for (let from = 0; ; from += 1000) {
  let q = supabase.from("listings").select("id, title, title_en, address, created_at, event_end, photos, details").eq("cat", CAT).eq("status", "active").range(from, from + 999);
  const { data, error } = await q;
  if (error) throw error;
  rows.push(...data);
  if (data.length < 1000) break;
}
const missing = rows
  .filter((r) => !(r.photos || []).length && r.details?.entityId)
  .filter((r) => !r.event_end || r.event_end >= today) // 끝난 행사는 사진을 채울 필요 없음
  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) // 최근 등록부터
  .slice(0, LIMIT)
  .map((r) => ({
    entity_id: r.details.entityId, title: r.title, title_en: r.title_en || null, address: r.address || null,
    official_url: r.details.website || r.details.officialUrl || r.details.instagram || null,
  }));
writeFileSync(OUT, JSON.stringify(missing, null, 1), "utf-8");
console.log(`사진 없는 ${CAT} 리스팅 ${rows.filter((r) => !(r.photos || []).length).length}건 중 ${missing.length}건 → ${OUT}`);
