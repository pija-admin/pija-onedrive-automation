// 자동화가 올린 새 즐길거리·업체를 실행마다 묶어서 알림(2026-12-03 사용자 결정: "하루 4번 돌 때마다 새 글이 올라오면 바로 알림").
// DB 트리거(notify_new_post_subscribers)는 자동화가 넣은 글(details.entityId)을 일부러 알림에서 뺀다 — 한 번에 수십 건이라
// 글마다 보내면 푸시가 쏟아지기 때문. 대신 이 스크립트가 "🎡 새 즐길거리 12건이 올라왔어요: ○○ 외 11건" 한 통을 보낸다.
//   - 받는 사람: 그 카테고리 새 글 알림(notif_settings.새글_즐길거리 / 새글_업체검색)을 켠 회원
//   - 언제: 자동화가 돌 때마다(하루 4번) 새 글이 있으면 바로. 단 밤 11시~아침 8시(싱가포르, 새벽 02:33 실행)엔 보내지 않고 08:33 실행 때 함께.
//   - 무엇을: 지난 묶음 알림 이후 새로 올라온(게시 중) 글. 처음엔 최근 24시간.
// 알림 행(notifications)이 생기면 기존 웹훅(send-push)이 푸시를 보내고, 누르면 그 카테고리 목록이 열린다(semoCat).
// 마지막으로 보낸 시각은 Supabase Storage app-content/digest-state.json에 남긴다.
//   node sync/scripts/notify-new-digest.mjs --cat fun|localbiz [--dry-run] [--force]
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";

const CAT = process.argv[process.argv.indexOf("--cat") + 1];
const DRY = process.argv.includes("--dry-run"), FORCE = process.argv.includes("--force");
const CONF = {
  fun: { setting: "새글_즐길거리", icon: "🎡", ko: "새 즐길거리" },
  localbiz: { setting: "새글_업체검색", icon: "🏪", ko: "새 업체" },
}[CAT];
const BUCKET = "app-content", STATE = "digest-state.json";
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function readState() {
  const { data } = await supabase.storage.from(BUCKET).download(STATE);
  if (!data) return {};
  try { return JSON.parse(Buffer.from(await data.arrayBuffer()).toString("utf-8")); } catch { return {}; }
}

async function main() {
  if (!CONF) { console.error("--cat fun|localbiz 필요"); process.exitCode = 1; return; }
  const now = Date.now();
  const sgHour = new Date(now + 8 * 3600e3).getUTCHours();
  const state = await readState();
  const last = state[CAT] ? Date.parse(state[CAT]) : now - 24 * 3600e3;
  // 조용한 시간(밤 11시~아침 8시, 새벽 02:33 실행 포함 — 2026-12-03 사용자 요청) — 보내지 않고 08:33 실행이 함께 보낸다
  if (!FORCE && (sgHour >= 23 || sgHour < 8)) { console.log(`조용한 시간(싱가포르 ${sgHour}시) — 다음 실행 때 함께 보냄`); return; }
  const { data: rows, error } = await supabase.from("listings").select("id, title, created_at, status, details")
    .eq("cat", CAT).gt("created_at", new Date(last).toISOString()).order("created_at", { ascending: false }).limit(1000);
  if (error) throw error;
  const fresh = (rows || []).filter((r) => r.details?.entityId && (r.status || "active") === "active" && !r.details?.hiddenFromList);
  if (!fresh.length) { console.log("새로 올라온 글 없음 — 알림 안 보냄"); return; }
  const first = fresh[fresh.length - 1].title || "";
  const body = fresh.length === 1 ? `${CONF.icon} ${CONF.ko}가 올라왔어요: ${first}` : `${CONF.icon} ${CONF.ko} ${fresh.length}건이 올라왔어요: ${first} 외 ${fresh.length - 1}건`;
  const users = [];
  for (let from = 0; ; from += 1000) {
    const { data, error: e } = await supabase.from("profiles").select("id, notif_settings").range(from, from + 999);
    if (e) throw e;
    users.push(...(data || []).filter((p) => p.notif_settings?.[CONF.setting] === true));
    if (!data || data.length < 1000) break;
  }
  console.log(`${body} → ${users.length}명`);
  if (DRY) return;
  for (let i = 0; i < users.length; i += 500) {
    const chunk = users.slice(i, i + 500).map((u) => ({ user_id: u.id, icon: CONF.icon, body, listing_id: null, category: CONF.setting }));
    const { error: e } = await supabase.from("notifications").insert(chunk);
    if (e) throw e;
  }
  const next = { ...state, [CAT]: new Date(now).toISOString() };
  await supabase.storage.from(BUCKET).upload(STATE, Buffer.from(JSON.stringify(next)), { contentType: "application/json", upsert: true });
  console.log("보냄");
}

await main();
