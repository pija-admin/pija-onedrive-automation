import { getEffectiveOperatingStatus } from "./operatingHours.js";

// 예약 만료까지 남은 시간을 정밀하게(일 → 시간 → 분) 표시 — 마지막 하루 동안 "0일 후"로만 뭉뚱그려지지 않도록
export function formatReservationCountdown(reservedUntil, en) {
  const msLeft = Math.max(0, reservedUntil - Date.now());
  const hoursLeft = msLeft / (60 * 60 * 1000);
  if (hoursLeft >= 24) {
    const days = Math.ceil(hoursLeft / 24);
    return en ? `Reservation auto-cancels in ${days} day${days > 1 ? "s" : ""}` : `${days}일 후 예약이 자동으로 취소돼요`;
  }
  if (hoursLeft >= 1) {
    const hours = Math.ceil(hoursLeft);
    return en ? `Reservation auto-cancels in ${hours}h` : `${hours}시간 후 예약이 자동으로 취소돼요`;
  }
  const mins = Math.max(1, Math.ceil(msLeft / (60 * 1000)));
  return en ? `Reservation auto-cancels in ${mins}min` : `${mins}분 후 예약이 자동으로 취소돼요`;
}

// 즐길거리(행사) 시작일·종료일 계산용 — 데모 실행 시점 기준 상대 날짜
export function fmtDate(d) {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}.${mm}.${dd}`;
}

// 정기모임·클럽은 "N일 전" 대신 창립일 기준 "since YYYY.MM.DD"로 보여준다(리스트·상세화면 공용).
export function sinceLabel(item, en, compact = false) {
  const raw = item.foundedAt || item.createdAt;
  if (!raw) return item.time;
  const d = new Date(raw);
  // compact: 한 줄에 방장·회원수와 같이 놓을 때 — "'26.09"처럼 연(2자리).월만.
  if (compact) return `'${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, "0")}~`;
  return `${en ? "Since " : "since "}${fmtDate(d)}`;
}

// 클럽 사진첩처럼 날짜뿐 아니라 몇 시에 올렸는지도 보여줘야 하는 곳에서 사용.
export function fmtDateTime(d) {
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${fmtDate(d)} ${hh}:${mi}`;
}

// 번개모임·클럽 일정·교류전처럼 "몇월 며칠 (요일) 몇시" 형태로 보여줘야 하는 곳에서 공용으로 쓴다.
export function fmtEventLikeDateTime(iso, en) {
  if (!iso) return null;
  const d = new Date(iso);
  const weekday = d.toLocaleDateString(en ? "en-US" : "ko-KR", { weekday: "short" });
  const datePart = en ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  const timePart = d.toLocaleTimeString(en ? "en-US" : "ko-KR", { hour: "numeric", minute: "2-digit" });
  return `${datePart} (${weekday}) ${timePart}`;
}

// 번개모임은 주최자가 "모임 종료하기"를 안 눌러도, 모임 날짜 다음날부터는 자동으로 종료된
//것으로 본다 — 안 그러면 이미 지난 모임이 계속 "참여중"·모집중으로 남아있게 된다.
export function isMeetupEnded(item) {
  if (!item) return false;
  if (item.status === "종료") return true;
  if (!item.meetupAt) return false;
  const d = new Date(item.meetupAt);
  const cutoff = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0);
  return Date.now() >= cutoff.getTime();
}

export function addDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d;
}

export function isOngoing(item) {
  if (!item.eventStartRaw || !item.eventEndRaw) return false;
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const nowMs = now.getTime();
  return item.eventStartRaw <= nowMs && nowMs <= item.eventEndRaw;
}

// 관광명소는 기간이 없어 isOngoing()이 항상 false다 — "진행중" 필터에서는 날짜로 진행중인
// 행사뿐 아니라, 지금 실제로 갈 수 있는(운영중/상시운영) 관광명소도 함께 보여준다. 운영중/상시운영
// 여부는 관리자 입력이 아니라 getEffectiveOperatingStatus()의 실시간 계산 결과를 따른다.
export function isCurrentlyAvailable(item) {
  if (isOngoing(item)) return true;
  if (item.funType !== "관광명소") return false;
  return ["운영중", "상시운영", "진행중"].includes(getEffectiveOperatingStatus(item));
}

// 정렬용 "이미 종료됨" 판정 — isOngoing()과 달리 "예정"(아직 시작 전) 이벤트는 종료로 취급하지
// 않는다(isOngoing만 쓰면 예정 이벤트가 종료 이벤트와 똑같이 하단으로 밀려버리는 문제가 있었음).
// 종료일이 있으면 종료일 기준, 없고 시작일만 있으면 시작일 기준, 둘 다 없는 상시 항목은 종료 없음.
export function isEndedEvent(item) {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const nowMs = now.getTime();
  if (item.eventEndRaw) return item.eventEndRaw < nowMs;
  if (item.eventStartRaw) return item.eventStartRaw < nowMs;
  return false;
}

// 일회성 행사(공연/축제·행사/이벤트/푸드/쇼핑 등 eventStart가 있는 항목)의 기간 앞에 붙일
// 상태 태그 — "예정"/"진행중"/"종료". isOngoing()과 같은 날짜 전용(시간 무시) 기준을 쓴다.
// eventStart/eventEnd 자체가 없는 상시 항목(관광명소 등)은 null.
export function eventDateTag(item) {
  if (!item.eventStartRaw || !item.eventEndRaw) return null;
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const nowMs = now.getTime();
  if (nowMs < item.eventStartRaw) return "upcoming";
  if (nowMs > item.eventEndRaw) return "ended";
  return "ongoing";
}

// 즐길거리 카테고리 아이콘 등에 "안읽음" 표시용 — 한 번도 안 열어본(viewTimestamps에 기록 없는) 항목이면 안읽음.
// 신규/업데이트 항목도 아직 안 열어봤다면 자연히 여기 포함되므로 별도 조건은 필요 없다. 한 번 열거나
// "모두 읽음으로 표시"를 누르면 viewTimestamps에 기록되어 이후로는 점이 뜨지 않는다.
// 가입한 시점(ms) — 이 시각 이전에 올라온 글은 처음 가입한 사람에게 "새 글"이 아니다(가입 직후 모든 카테고리에 N이 떠 있던 문제).
// "가입한 뒤에 새로 생긴 것"만 안읽음으로 센다. 앱이 로그인 정보를 읽으면 setUnreadSince(가입 시각)로 정해 두고,
// isUnread / newBadgeStatus가 공통으로 이 기준을 본다(글 등록·끌어올리기 시각인 createdAt 기준).
let unreadSinceMs = 0;
export function setUnreadSince(ms) { unreadSinceMs = Number(ms) > 0 ? Number(ms) : 0; }
const predatesAccount = (item) => unreadSinceMs > 0 && !!item.createdAt && item.createdAt <= unreadSinceMs;

export function isUnread(item, viewTimestamps) {
  if (predatesAccount(item)) return false;
  return !(viewTimestamps && viewTimestamps[item.id]);
}

// 목록 카드에 "NEW"/"UPDATE" 태그를 다는 용도 — EventRow.jsx/BizCard.jsx에서 이미 쓰던 기준을
// 그대로 공용 함수로 뽑았다: (1) 한 번도 안 열어봤고(unread) (2) 14일 이내에 등록/수정됐으면
// 배지를 보여준다 — 안 읽었어도 너무 오래된 글이면 이제와서 "새 글"이라고 띄울 필요 없어서.
// 그중 등록 시각과 수정 시각이 5분 이내로 같으면(=등록 직후, 아직 아무도 수정 안 함) "new",
// 그 뒤로 실제 수정이 있었으면 "update". 둘 다 아니면 null(태그 없음).
export function newBadgeStatus(item, viewTimestamps) {
  const isUnread = !(viewTimestamps && viewTimestamps[item.id]) && !predatesAccount(item);
  if (!isUnread) return null;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const isRecentlyUpdated = !!item.updatedAt && (Date.now() - item.updatedAt < 14 * DAY_MS);
  if (!isRecentlyUpdated) return null;
  const isFreshlyCreated = item.createdAt && item.updatedAt && Math.abs(item.createdAt - item.updatedAt) < 5 * 60 * 1000;
  return isFreshlyCreated ? "new" : "update";
}

export function eventRange(startOffset, endOffset) {
  const s = addDays(startOffset);
  const e = addDays(endOffset);
  s.setHours(0, 0, 0, 0);
  e.setHours(0, 0, 0, 0);
  return { eventStart: fmtDate(s), eventEnd: fmtDate(e), eventStartRaw: s.getTime(), eventEndRaw: e.getTime() };
}

// 실제 달력 날짜(고정일) 기반 — 종료일이 없으면(상시/문의) 넉넉히 먼 미래로 잡아 '진행중' 판정만 되게 함
export function fixedRange(sy, sm, sd, ey, em, ed) {
  const s = new Date(sy, sm - 1, sd, 0, 0, 0, 0);
  const hasEnd = typeof ey === "number";
  const e = hasEnd ? new Date(ey, em - 1, ed, 0, 0, 0, 0) : new Date(sy + 1, sm - 1, sd, 0, 0, 0, 0);
  return { eventStart: fmtDate(s), eventEnd: hasEnd ? fmtDate(e) : "상시(문의)", eventStartRaw: s.getTime(), eventEndRaw: e.getTime() };
}

// Supabase listings 행(cat="fun")을 예전 SEED_LISTINGS 항목과 동일한 flat 구조로 복원.
// details jsonb를 먼저 펼치고 실제 컬럼 값으로 덮어써서, scripts/seed-supabase.mjs의 mapListing()과 정확히 대칭되게 맞춤.
// "3시간 전"/"2일 전" 같은 상대시간 표시 — 다른 카테고리는 목데이터에 고정 문자열로 박혀있지만,
// fun 항목은 실제 updated_at이 있으므로 여기서 직접 계산한다.
export function formatRelativeTime(ms, en) {
  if (!ms) return en ? "Just now" : "PIJA 등록";
  const diff = Date.now() - ms;
  const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  if (diff < MIN) return en ? "Just now" : "방금";
  if (diff < HOUR) return en ? `${Math.floor(diff / MIN)}m ago` : `${Math.floor(diff / MIN)}분 전`;
  if (diff < DAY) return en ? `${Math.floor(diff / HOUR)}h ago` : `${Math.floor(diff / HOUR)}시간 전`;
  if (diff < 30 * DAY) return en ? `${Math.floor(diff / DAY)}d ago` : `${Math.floor(diff / DAY)}일 전`;
  // 30일이 넘으면 "PIJA 등록" 대신 실제 날짜(2026-11-15 사용자 피드백: "PIJA등록이 아니라 날짜가 나와야").
  const d = new Date(ms);
  return en ? `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}` : `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

// 중고거래 리스트 카드처럼 "등록된 지 며칠 됐는지"가 계속 의미 있는 곳용(사용자 피드백
// 2026-10-31: "중고거래 리스트에는 PIJA 등록이 아니라 며칠전 이런게 나와야지") — formatRelativeTime의
// 30일 cap을 없애고, 30일이 넘어도 계속 "N일 전"으로 센다. ms가 아예 없을 때만(실제 매물엔
// 거의 없는 경우 — DB created_at은 NOT NULL) formatRelativeTime과 같은 "방금"/"PIJA 등록" 처리로 넘긴다.
export function formatRelativeTimeUncapped(ms, en) {
  if (!ms) return formatRelativeTime(ms, en);
  const diff = Date.now() - ms;
  const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  if (diff < MIN) return en ? "Just now" : "방금";
  if (diff < HOUR) return en ? `${Math.floor(diff / MIN)}m ago` : `${Math.floor(diff / MIN)}분 전`;
  if (diff < DAY) return en ? `${Math.floor(diff / HOUR)}h ago` : `${Math.floor(diff / HOUR)}시간 전`;
  return en ? `${Math.floor(diff / DAY)}d ago` : `${Math.floor(diff / DAY)}일 전`;
}

// 댓글처럼 "정확히 언제"가 의미 있는 곳용 — formatRelativeTime은 30일 넘으면 글 목록용
// "PIJA 등록"/"Registered"를 돌려주는데, 댓글엔 그 문구가 의미 없다(사용자 피드백 2026-10-12:
// "댓글에 PIJA등록은 뭐지? 필요없음 삭제"). 30일 이내는 그대로, 그보다 오래되면 실제 날짜로.
export function formatRelativeOrDate(ms, en) {
  if (!ms || Date.now() - ms < 30 * 24 * 60 * 60 * 1000) return formatRelativeTime(ms, en);
  const d = new Date(ms);
  return en ? `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}` : `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

// 중고거래 상세용 — 29일 전처럼 애매한 상대시간이 아니라 항상 실제 날짜만 보여준다(사용자
// 피드백 2026-10-31: "기념품 상세화면은 왜 29일전으로 나와? 날짜로 안나오고?" — 처음엔
// formatRelativeOrDate(30일 cap)를 썼는데, 리뷰·댓글과 달리 중고거래 상세는 "언제 올라온
// 글인지"가 아니라 "등록 날짜"를 보여주는 자리라 나이와 무관하게 항상 날짜로 고정한다).
export function formatDateOnly(ms, en) {
  if (!ms) return en ? "Registered" : "PIJA 등록";
  const d = new Date(ms);
  return en ? `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}` : `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

// 가입일과 오늘 사이의 "만 24시간이 지났는지"가 아니라 달력상 며칠 지났는지를 센다 —
// 어제 밤 늦게 가입한 사람은 아직 24시간이 안 지났어도 날짜로는 이미 "어제 가입"인데,
// 경과 밀리초로만 계산하면 자정을 넘겨도 계속 "오늘 가입"으로 보이는 문제가 있었다.
function calendarDaysSince(joinedAt) {
  const j = new Date(joinedAt);
  const now = new Date();
  const jMidnight = new Date(j.getFullYear(), j.getMonth(), j.getDate());
  const nMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((nMidnight - jMidnight) / (24 * 60 * 60 * 1000));
}

export function membershipDurationLabel(joinedAt, en) {
  if (!joinedAt) return en ? "New member" : "새 회원";
  const days = calendarDaysSince(joinedAt);
  if (days < 1) return en ? "Joined today" : "오늘 가입";
  if (days < 30) return en ? `${days} days on PIJA` : `가입 ${days}일차`;
  const months = Math.floor(days / 30);
  if (months < 12) return en ? `${months} months on PIJA` : `가입 ${months}개월차`;
  const years = Math.floor(months / 12);
  return en ? `${years}y ${months % 12}mo on PIJA` : `가입 ${years}년 ${months % 12}개월차`;
}

export function membershipDurationShort(joinedAt, en) {
  if (!joinedAt) return en ? "New" : "신규";
  const days = calendarDaysSince(joinedAt);
  if (days < 1) return en ? "Today" : "오늘";
  if (days < 30) return en ? `${days}d` : `${days}일`;
  const months = Math.floor(days / 30);
  if (months < 12) return en ? `${months}mo` : `${months}개월`;
  const years = Math.floor(months / 12);
  return en ? `${years}y ${months % 12}mo` : `${years}년 ${months % 12}개월`;
}

// 신고 채팅 메시지 타임스탬프 — 24시간제 "HH:mm" (오전/오후 표기는 글씨가 많아져 지저분하다는 피드백으로 뺐다).
export function formatChatTime(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

// 신고 채팅 날짜 구분선 — 카톡처럼 "2026년 8월 23일 일요일".
export function formatChatDate(ms) {
  const d = new Date(ms);
  const WEEKDAYS = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}`;
}

export function isSameDay(msA, msB) {
  const a = new Date(msA), b = new Date(msB);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function joinDateLabel(joinedAt, en) {
  if (!joinedAt) return en ? "Join date unavailable" : "가입일 정보 없음";
  const d = new Date(joinedAt);
  return en ? `Joined ${d.getFullYear()}.${d.getMonth() + 1}` : `가입일 ${d.getFullYear()}년 ${d.getMonth() + 1}월`;
}
