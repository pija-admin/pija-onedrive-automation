// 자동화가 찾은 대표 사진을 PIJA 앱 DB(Supabase)에 반영한다 — README 15번(사진 수집).
// 엑셀에는 사진 파일을 담지 않으므로(README), Claude 단계가 work/photos.json에 후보 이미지 URL을 남기고
// 엑셀 → DB 동기화(sync-*-listings.mjs)로 리스팅이 생긴 다음 이 스크립트가 돈다.
//
// work/photos.json 형식: [{ "entity_id": "SGB-1271", "image_urls": ["https://..."], "source": "공식 인스타그램" }, ...]
//
// 하는 일(리스팅마다):
//   - details.entityId로 listings(cat=fun|localbiz)를 찾는다. 이미 사진이 있으면(관리자·이전 실행) 건드리지 않는다.
//   - 이미지 URL을 최대 5장 내려받아 진짜 이미지이고 너비 400px 이상인 것만 쓴다(README: 로고·저해상도 금지).
//   - 원본은 최대 너비 1280px JPEG으로 listing-photos 버킷에 올리고 photos 배열에 넣는다.
//   - 첫 장으로 대표 썸네일(너비 400px — README 15번, src/logic/images.ts와 같은 기준)을 만들어 details.coverThumbnail에.
//   - details.imageRightsNote에 출처를 남긴다(README: 라이선스는 따로 확인하지 않되 출처는 남김).
//
//   node sync/scripts/upload-photos.mjs --cat localbiz [--dry-run]
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import sharp from "sharp";
import { existsSync, readFileSync } from "node:fs";

const DRY_RUN = process.argv.includes("--dry-run");
const CAT = process.argv[process.argv.indexOf("--cat") + 1];
const INPUT = process.env.PHOTOS_JSON || "work/photos.json";
const BUCKET = "listing-photos";
const MAX_PER_LISTING = 5;

async function fetchImage(url) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("https만 허용");
  const res = await fetch(url, { headers: { "User-Agent": "pija-automation/1.0" }, signal: AbortSignal.timeout(20000), redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!type.startsWith("image/")) throw new Error(`이미지가 아님(${type})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error("15MB 초과");
  const meta = await sharp(buf).metadata();
  if (!meta.width || meta.width < 400) throw new Error(`너비 ${meta.width}px — 400px 미만`);
  return buf;
}

async function main() {
  if (!["fun", "localbiz"].includes(CAT)) throw new Error("--cat fun|localbiz 필요");
  if (!existsSync(INPUT)) { console.log(`사진 후보 파일 없음(${INPUT}) — 건너뜀`); return; }
  const items = JSON.parse(readFileSync(INPUT, "utf-8"));
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const log = { ok: [], skipped: [], failed: [] };

  for (const it of items) {
    const entityId = it.entity_id;
    const { data: rows, error } = await supabase.from("listings").select("id, photos, details").eq("cat", CAT).eq("details->>entityId", entityId);
    if (error) { log.failed.push(`${entityId}: ${error.message}`); continue; }
    const row = rows?.[0];
    if (!row) { log.skipped.push(`${entityId}: DB에 아직 없음(보류 행이거나 동기화 전)`); continue; }
    if ((row.photos || []).length > 0) { log.skipped.push(`${entityId}: 이미 사진 있음`); continue; }

    const bufs = [];
    for (const url of (it.image_urls || []).slice(0, MAX_PER_LISTING * 2)) {
      if (bufs.length >= MAX_PER_LISTING) break;
      try { bufs.push(await fetchImage(url)); } catch (e) { log.failed.push(`${entityId} ${url}: ${e.message}`); }
    }
    if (!bufs.length) { log.skipped.push(`${entityId}: 쓸 수 있는 이미지 없음`); continue; }
    if (DRY_RUN) { log.ok.push(`${entityId}: ${bufs.length}장(dry-run)`); continue; }

    const ts = Date.now();
    const urls = [];
    for (const [i, b] of bufs.entries()) {
      const jpg = await sharp(b).rotate().resize({ width: 1280, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      const path = `${CAT}/${row.id}/auto-${ts}-${i}.jpg`;
      const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, jpg, { contentType: "image/jpeg", upsert: true });
      if (upErr) { log.failed.push(`${entityId} 업로드: ${upErr.message}`); continue; }
      urls.push(supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl);
    }
    if (!urls.length) continue;
    const thumb = await sharp(bufs[0]).rotate().resize({ width: 400, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    const tpath = `${CAT}/${row.id}/cover-thumb-${ts}.jpg`;
    const { error: tErr } = await supabase.storage.from(BUCKET).upload(tpath, thumb, { contentType: "image/jpeg", upsert: true });
    const details = { ...row.details, imageRightsNote: it.source || (it.image_urls || [])[0] || null };
    if (!tErr) details.coverThumbnail = supabase.storage.from(BUCKET).getPublicUrl(tpath).data.publicUrl;
    const { error: dbErr } = await supabase.from("listings").update({ photos: urls, details }).eq("id", row.id);
    if (dbErr) log.failed.push(`${entityId} DB: ${dbErr.message}`);
    else log.ok.push(`${entityId}: ${urls.length}장`);
  }
  console.log(JSON.stringify(log, null, 1));
}

main().catch((e) => { console.error("사진 반영 실패:", e); process.exit(1); });
