// 사진 보충(2026-12-02 사용자 요청: "왜 최근에 올라온 즐길거리는 사진이 하나도 없어? 최대한 사진을 찾아서 넣어주고 그렇게 규칙세팅").
// upload-photos.mjs는 Claude 단계가 work/photos.json에 사진 주소를 적어 둔 리스팅만 처리해서, 거기서 빠지면 사진 없이 게시됐다.
// 이 스크립트는 Claude 없이(사용량 0) 사진 없는 게시 중 리스팅의 공식 페이지(details.website/officialUrl/bookingUrl)를 열어
// 대표 이미지(og:image·twitter:image·JSON-LD image·본문 큰 이미지)를 찾아 올린다. 매 실행 upload-photos 다음에 돈다.
//
//   node sync/scripts/fill-photos-from-site.mjs --cat fun|localbiz [--limit 80] [--dry-run]
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import sharp from "sharp";

const DRY_RUN = process.argv.includes("--dry-run");
const CAT = process.argv[process.argv.indexOf("--cat") + 1];
const LIMIT = Number(process.argv.includes("--limit") ? process.argv[process.argv.indexOf("--limit") + 1] : 80);
const BUCKET = "listing-photos";
const MAX_PER_LISTING = 3;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const BAD = /(megamenu|header|footer|navigation|navbar|minibanner|ebnr|logo|icon|favicon|sprite|avatar|placeholder|blank|pixel|spacer|badge|qr[-_]?code|\.svg(\?|$)|\.gif(\?|$)|data:)/i;

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(15000), redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!/html/i.test(type)) throw new Error(`HTML 아님(${type})`);
  return { html: (await res.text()).slice(0, 2_000_000), finalUrl: res.url || url };
}

async function fetchImage(url) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("https만 허용");
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "image/*" }, signal: AbortSignal.timeout(20000), redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!type.startsWith("image/") || /svg|gif/i.test(type)) throw new Error(`쓸 수 없는 형식(${type})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 15 * 1024 * 1024) throw new Error("15MB 초과");
  const meta = await sharp(buf).metadata();
  if (!meta.width || meta.width < 400) throw new Error(`너비 ${meta.width}px — 400px 미만`);
  if (meta.height && meta.width / meta.height > 4) throw new Error("가로로 너무 긴 배너");
  return buf;
}

const attr = (tag, name) => tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];
const decode = (s) => s.replace(/&amp;/g, "&").replace(/&#x2F;/gi, "/").replace(/&#47;/g, "/");

export function imageCandidates(html, base) {
  // meta(og:image 등)·JSON-LD가 공식 대표 이미지 — 있으면 그것만 쓰고, 없을 때만 본문 이미지를 본다.
  const out = [];
  const add = (u) => {
    if (!u) return;
    try { const abs = new URL(decode(u.trim()), base).href; if (!BAD.test(abs) && !out.includes(abs)) out.push(abs); } catch { /* 무시 */ }
  };
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = (attr(tag, "property") || attr(tag, "name") || "").toLowerCase();
    if (["og:image", "og:image:secure_url", "og:image:url", "twitter:image", "twitter:image:src"].includes(key)) add(attr(tag, "content"));
  }
  for (const tag of html.match(/<link\b[^>]*rel=["']image_src["'][^>]*>/gi) || []) add(attr(tag, "href"));
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (v) => {
        if (!v) return;
        if (Array.isArray(v)) return v.forEach(walk);
        if (typeof v === "object") { if (v.image) { const im = v.image; (Array.isArray(im) ? im : [im]).forEach((x) => add(typeof x === "string" ? x : x?.url)); } Object.values(v).forEach((x) => typeof x === "object" && walk(x)); }
      };
      walk(JSON.parse(m[1]));
    } catch { /* 무시 */ }
  }
  if (out.length) return out;
  // 본문 이미지 — 크기 힌트가 큰 것 먼저(머리말·메뉴 영역은 뺀다)
  html = html.replace(/<header[\s\S]*?<\/header>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, "");
  const imgs = [];
  for (const tag of html.match(/<img\b[^>]*>/gi) || []) {
    const src = attr(tag, "data-src") || attr(tag, "data-lazy-src") || attr(tag, "src") || attr(tag, "srcset")?.split(",").pop()?.trim().split(/\s+/)[0];
    const w = Number(attr(tag, "width")) || 0;
    if (src && (w === 0 || w >= 400)) imgs.push({ src, w });
  }
  imgs.sort((a, b) => b.w - a.w).slice(0, 12).forEach((i) => add(i.src));
  return out;
}

async function main() {
  if (!["fun", "localbiz"].includes(CAT)) throw new Error("--cat fun|localbiz 필요");
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const today = new Date().toISOString().slice(0, 10);
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("listings").select("id, title, created_at, event_end, photos, details").eq("cat", CAT).eq("status", "active").range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  const targets = rows
    .filter((r) => !(r.photos || []).length)
    .filter((r) => !r.event_end || r.event_end >= today)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, LIMIT);
  const log = { ok: [], skipped: [] };
  const pageCache = new Map();
  for (const row of targets) {
    const d = row.details || {};
    const pages = [d.website, d.officialUrl, d.bookingUrl, d.ticketUrl, d.sourceUrl].filter((u) => typeof u === "string" && /^https:\/\//.test(u) && !/instagram\.com|facebook\.com|tiktok\.com/i.test(u));
    if (!pages.length) { log.skipped.push(`${row.title}: 공식 페이지 주소 없음`); continue; }
    const bufs = [], used = [];
    for (const page of [...new Set(pages)]) {
      if (bufs.length >= MAX_PER_LISTING) break;
      let cands = pageCache.get(page);
      if (!cands) {
        try { const { html, finalUrl } = await fetchText(page); cands = imageCandidates(html, finalUrl); } catch (e) { cands = []; log.skipped.push(`${row.title}: 페이지 열기 실패 ${e.message}`); }
        pageCache.set(page, cands);
      }
      for (const url of cands.slice(0, 10)) {
        if (bufs.length >= MAX_PER_LISTING) break;
        try { bufs.push(await fetchImage(url)); used.push(url); } catch { /* 다음 후보 */ }
      }
    }
    if (!bufs.length) { log.skipped.push(`${row.title}: 쓸 만한 이미지 없음`); continue; }
    if (DRY_RUN) { log.ok.push(`${row.title}: ${bufs.length}장(dry-run) ${used[0]}`); continue; }
    const ts = Date.now();
    const urls = [];
    for (const [i, b] of bufs.entries()) {
      const jpg = await sharp(b).rotate().resize({ width: 1280, withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
      const path = `${CAT}/${row.id}/site-${ts}-${i}.jpg`;
      const { error } = await supabase.storage.from(BUCKET).upload(path, jpg, { contentType: "image/jpeg", upsert: true });
      if (!error) urls.push(supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl);
    }
    if (!urls.length) { log.skipped.push(`${row.title}: 업로드 실패`); continue; }
    const thumb = await sharp(bufs[0]).rotate().resize({ width: 400, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    const tpath = `${CAT}/${row.id}/cover-thumb-${ts}.jpg`;
    const { error: tErr } = await supabase.storage.from(BUCKET).upload(tpath, thumb, { contentType: "image/jpeg", upsert: true });
    // 그사이 관리자가 사진을 넣었으면 덮지 않는다
    const { data: fresh } = await supabase.from("listings").select("photos, details").eq("id", row.id).single();
    if ((fresh?.photos || []).length) { log.skipped.push(`${row.title}: 그사이 사진이 생김`); continue; }
    const details = { ...(fresh?.details || d), imageRightsNote: `공식 페이지 대표 이미지: ${used[0]}` };
    if (!tErr) details.coverThumbnail = supabase.storage.from(BUCKET).getPublicUrl(tpath).data.publicUrl;
    const { error: dbErr } = await supabase.from("listings").update({ photos: urls, details }).eq("id", row.id);
    if (dbErr) log.skipped.push(`${row.title}: DB ${dbErr.message}`); else log.ok.push(`${row.title}: ${urls.length}장`);
  }
  console.log(`대상 ${targets.length}건 · 채움 ${log.ok.length}건 · 못 채움 ${log.skipped.length}건`);
  console.log(JSON.stringify(log, null, 1));
}

main().catch((e) => { console.error("사진 보충 실패:", e); process.exit(1); });
