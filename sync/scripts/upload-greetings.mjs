// 월간 홈 인사말 올리기(2026-12-03 사용자 요청: 한 달에 한 번 새 문구 + 한국·싱가포르 유행어 팔로업).
//   node sync/scripts/upload-greetings.mjs --existing   → 앱 문구 목록(지금 올라가 있는 월간 문구)을 work/existing-greetings.txt로
//   node sync/scripts/upload-greetings.mjs [--dry-run]  → work/greetings-monthly.json 검사 후 Supabase Storage app-content/greetings-monthly.json에 올림
// 앱(PIJA useMonthlyGreetings)은 하루 한 번 이 파일을 받아 기존 문구에 섞는다. 지난 회차 문구는 유행 문구 2회차·오래 쓰는 문구 6회차까지만 남긴다.
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const BUCKET = "app-content", PATH = "greetings-monthly.json", KEEP = 1000; // 안전 상한
// 얼마나 남길지(2026-12-03 사용자 결정): 유행을 타는 문구는 최근 2회차(약 한 달)만, 오래 써도 되는 문구는 최근 6회차(약 석 달)까지.
const EVERGREEN = new Set(["quiz", "humor", "cheer", "health", "fitness", "living", "pets", "family", "books"]);
const KEEP_RUNS_TREND = 2, KEEP_RUNS_EVERGREEN = 6;
const KINDS = new Set(["slang-kr", "slang-sg", "fashion", "beauty", "health", "fitness", "travel", "living", "pets", "family", "books", "sports", "shopping",
  "brand", "celeb", "music", "screen", "food", "hotplace", "tech", "quiz", "trend", "season", "humor", "cheer"]);
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function current() {
  const { data } = await supabase.storage.from(BUCKET).download(PATH);
  if (!data) return { items: [] };
  try { return JSON.parse(Buffer.from(await data.arrayBuffer()).toString("utf-8")); } catch { return { items: [] }; }
}

async function main() {
  if (process.argv.includes("--existing")) {
    const cur = await current();
    writeFileSync("work/existing-greetings.txt", (cur.items || []).map((x) => x.ko.replace(/\n/g, " / ")).join("\n"));
    console.log(`기존 월간 문구 ${(cur.items || []).length}개 → work/existing-greetings.txt`);
    return;
  }

  if (!existsSync("work/greetings-monthly.json")) { console.error("work/greetings-monthly.json 없음 — 올리지 않음"); { process.exitCode = 1; return; } }
  const made = JSON.parse(readFileSync("work/greetings-monthly.json", "utf-8"));
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const seen = new Set();
  const fresh = [];
  const rejected = [];
  for (const x of made.items || []) {
    const ko = String(x?.ko || "").trim(), en = String(x?.en || "").trim();
    const why = !KINDS.has(x?.kind) ? "kind" : !ko || !en ? "빈 칸" : ko.split("\n").length > 2 || en.split("\n").length > 2 ? "3줄 이상" : ko.length > 120 || en.length > 160 ? "너무 김" : !/[가-힣]/.test(ko) ? "한국어 없음" : /[가-힣]/.test(en) && !/^Q\./.test(en) ? "영어에 한글" : seen.has(norm(ko)) ? "중복" : "";
    if (why) { rejected.push(`${why}: ${ko.slice(0, 30)}`); continue; }
    seen.add(norm(ko));
    fresh.push({ kind: x.kind, ko, en, run: made.month || null });
  }
  if (fresh.length < 50) { console.error(`쓸 만한 문구가 ${fresh.length}개뿐 — 올리지 않음`); console.error(rejected.slice(0, 20).join("\n")); { process.exitCode = 1; return; } }
  const cur = await current();
  // 예전 파일엔 문구별 회차(run)가 없을 수 있어 파일의 month로 채운다
  const prev = (cur.items || []).map((p) => ({ ...p, run: p.run || cur.month || "0000-00-a" }));
  const runs = [...new Set([made.month || "9999-99-z", ...prev.map((p) => p.run)])].sort().reverse(); // 최신 회차 먼저
  const rank = (r) => runs.indexOf(r);
  const kept = prev.filter((p) => !seen.has(norm(p.ko)) && rank(p.run) < (EVERGREEN.has(p.kind) ? KEEP_RUNS_EVERGREEN : KEEP_RUNS_TREND));
  const dropped = prev.length - kept.length;
  const merged = [...fresh, ...kept].slice(0, KEEP);
  console.log(`지난 문구 정리: 유지 ${kept.length}개, 뺌 ${dropped}개(유행 문구 ${KEEP_RUNS_TREND}회차·오래 쓰는 문구 ${KEEP_RUNS_EVERGREEN}회차 넘은 것 + 중복)`);
  const out = { version: 1, month: made.month || null, updatedAt: new Date().toISOString(), items: merged };
  console.log(`새 문구 ${fresh.length}개(제외 ${rejected.length}) + 지난 문구 ${merged.length - fresh.length}개 = ${merged.length}개`);
  const byKind = {}; for (const x of fresh) byKind[x.kind] = (byKind[x.kind] || 0) + 1; console.log(JSON.stringify(byKind));
  if (process.argv.includes("--dry-run")) return;
  const { error } = await supabase.storage.from(BUCKET).upload(PATH, Buffer.from(JSON.stringify(out)), { contentType: "application/json", upsert: true });
  if (error) { console.error("올리기 실패:", error.message); { process.exitCode = 1; return; } }
  console.log("올림:", supabase.storage.from(BUCKET).getPublicUrl(PATH).data.publicUrl);
}

await main();
