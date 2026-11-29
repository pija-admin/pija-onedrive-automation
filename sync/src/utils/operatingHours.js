// 즐길거리(fun)의 "운영중"/"운영종료"를 관리자가 직접 입력하지 않고, hoursNote(운영시간
// 텍스트)를 읽어서 지금 시각(싱가포르 기준) 기준으로 실시간 계산한다. 대상은 "상시 이용 가능한"
// 성격의 4개 세부카테고리(관광명소/공원·산책/전시·박물/액티비티) 중 hoursNote가 실제로 있는
// 항목만이다 — hoursNote가 없는 전시·박물(예: 기간 한정 전시)은 예정/진행중/종료처럼 날짜
// 기반으로 관리자가 직접 관리하는 이벤트성 항목이라 이 계산 대상이 아니다.
//
// hoursNote는 실제 데이터를 보면 형식이 제각각이라(요일별 시간대, 24시간, 회차제, 예약제,
// 날씨 의존 등) 전부 정확히 파싱할 수는 없다 — 파싱되는 절(clause)만 반영하고, 파싱 안 되는
// 절은 조용히 무시한다(그 절 하나 때문에 전체를 포기하지 않음). 오늘 요일에 해당하는 절을 하나도
// 못 찾으면 "확인 필요"로 표시해 잘못된 확신을 주지 않는다.

export const HOURS_BASED_FUN_TYPES = ["관광명소", "공원·산책", "전시·박물", "액티비티"];

// 관리자가 예외로 직접 지정하는 값 — 시간 정보가 있어도 이 값이 있으면 무조건 우선한다.
export const FUN_CLOSED_STATUSES = ["폐업", "임시휴관"];

const DAY_INDEX = { "일": 0, "월": 1, "화": 2, "수": 3, "목": 4, "금": 5, "토": 6 };
const SEP = "[–—~\\-]"; // en dash / em dash / tilde / hyphen — 원본 데이터에 전부 섞여 쓰인다
const TIME_RANGE_RE = new RegExp(`(\\d{1,2}):(\\d{2})\\s*${SEP}\\s*(\\d{1,2}):(\\d{2})`);
const TIME_RANGE_RE_G = new RegExp(`(\\d{1,2}):(\\d{2})\\s*${SEP}\\s*(\\d{1,2}):(\\d{2})`, "g");
const TIME_TOKEN_RE = /(\d{1,2}):(\d{2})/g;
const DAY_RANGE_RE = new RegExp(`^([일월화수목금토])\\s*${SEP}\\s*([일월화수목금토])$`);

// 브라우저(Intl)는 대체로 문제없지만, RN(Hermes) 쪽에서 이 문자열 왕복 변환 방식이 기기별로
// 깨지는 게 확인돼(2026-09-28, src/logic/operatingHours.ts 참고) 같은 함수를 쓰는 이 파일도
// 동일하게 안전한 방식으로 통일한다. 싱가포르는 DST 없는 고정 UTC+8이라 산술로 계산하고, 그
// 결과의 UTC 필드를 싱가포르 벽시계 시각으로 취급한다 — 이 값을 읽는 곳은 getUTCDay 등을 써야 한다.
function nowInSingapore() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000);
}

// "일–목" 같은 요일 구간 텍스트를 요일 인덱스 집합(Set<0~6>)으로. 못 알아듣는 조각(공휴일,
// 학교방학 등 부가 설명)은 조용히 건너뛴다 — 그것 때문에 전체를 실패시키지 않는다.
function parseDayPart(raw) {
  let s = (raw || "").trim().replace(/^(기본|통상|보통|평소)\s*/, "");
  if (!s) return null;
  const days = new Set();
  for (let tok of s.split(/[·,、/\s]+/).map(t => t.trim()).filter(Boolean)) {
    tok = tok.replace(/요일$/, "");
    if (tok === "매일") { for (let i = 0; i < 7; i++) days.add(i); continue; }
    if (tok === "평일") { [1, 2, 3, 4, 5].forEach(d => days.add(d)); continue; }
    if (tok === "주말") { [0, 6].forEach(d => days.add(d)); continue; }
    const range = tok.match(DAY_RANGE_RE);
    if (range) {
      let i = DAY_INDEX[range[1]]; const end = DAY_INDEX[range[2]];
      // eslint-disable-next-line no-constant-condition
      while (true) { days.add(i); if (i === end) break; i = (i + 1) % 7; }
      continue;
    }
    if (DAY_INDEX[tok] !== undefined) days.add(DAY_INDEX[tok]);
    // 그 외(공휴일/학교방학/알 수 없는 단어)는 무시
  }
  return days.size > 0 ? days : null;
}

// 같은 요일 집합인지(순서 무관) 비교 — 한 절 안에서 같은 요일이 다시 나오면(점심 브레이크처럼
// 시간대만 여러 개) 새 그룹을 만들지 않고 기존 그룹에 시간대만 추가하기 위해 필요하다.
function sameDaySet(a, b) {
  if (a.size !== b.size) return false;
  for (const d of a) if (!b.has(d)) return false;
  return true;
}

// 세미콜론으로 나뉜 각 절을 "요일 + 시간대(또는 회차 목록)" 그룹의 배열로 해석 시도. 실패하면
// null — 호출부가 그 절을 그냥 건너뛴다(전체를 포기하지 않음).
//
// 한 절 안에 요일+시간대 쌍이 여러 개 콤마로 나열되는 경우가 실제 데이터에 흔하다(예: "월-목
// 11:00-22:00, 금-일 10:00-22:30" — 세미콜론 없이 한 줄로 들어옴). 예전엔 절 전체에서 "첫
// 시간대 앞의 텍스트"만 요일로 보고 나머지 시간대에도 그 요일을 그대로 썼는데, 그러면 두 번째
// 이후 시간대의 진짜 요일(위 예시의 "금-일")이 통째로 무시돼서 그 요일엔 hoursNote가 있는데도
// "오늘 요일이 없음"으로 판정돼 무조건 운영종료로 나왔다(금·토·일요일 전부 영향). 각 시간대
// 앞의 텍스트를 매번 새로 읽되, 그 자리에 인식되는 요일이 없으면(콤마 하나뿐 등) "월 09:00-13:00,
// 17:00-21:00"(점심 브레이크) 케이스처럼 직전 요일을 그대로 이어받는다.
function parseClause(clause) {
  const rangeMatches = [...clause.matchAll(TIME_RANGE_RE_G)];
  if (rangeMatches.length > 0) {
    const groups = [];
    let cursor = 0;
    let lastDays = null;
    for (const m of rangeMatches) {
      const segment = clause.slice(cursor, m.index).replace(/^[,、\/]+/, "");
      const days = parseDayPart(segment) || lastDays;
      cursor = m.index + m[0].length;
      if (!days) continue; // 요일을 아예 못 찾았고 이어받을 직전 요일도 없으면 이 시간대는 건너뜀
      lastDays = days;
      const startMin = Number(m[1]) * 60 + Number(m[2]);
      const endMin = Number(m[3]) * 60 + Number(m[4]);
      if (endMin === startMin) continue; // 폭이 0인 범위는 오타로 보고 건너뜀
      // endMin <= startMin이면 "05:00–02:00"처럼 자정을 넘겨 다음날로 이어지는 범위.
      let grp = groups.find(g => sameDaySet(g.days, days));
      if (!grp) { grp = { days, ranges: [] }; groups.push(grp); }
      grp.ranges.push({ startMin, endMin });
    }
    return groups.length > 0 ? groups : null;
  }
  // 범위(–)가 아니라 "10:00·11:00·13:00..." 처럼 회차 시각을 나열한 경우 — 첫 회차 시작부터
  // 마지막 회차까지를 전부 운영중으로 본다.
  const tokens = [...clause.matchAll(TIME_TOKEN_RE)];
  if (tokens.length >= 2) {
    const firstIdx = tokens[0].index;
    const dayPart = clause.slice(0, firstIdx);
    const days = parseDayPart(dayPart);
    if (!days) return null;
    const mins = tokens.map(m => Number(m[1]) * 60 + Number(m[2]));
    return [{ days, ranges: [{ startMin: Math.min(...mins), endMin: Math.max(...mins) }] }];
  }
  return null;
}

// 자정을 넘겨 다음날로 이어지는 범위("05:00–02:00")까지 고려해서, 이 절이 지금 이 순간을
// 덮는지 판정한다. 오늘 시작한 회차뿐 아니라, 어제 시작해서 자정 넘어 아직 안 끝난 회차도 포함.
function rangeCoversNow(days, startMin, endMin, now) {
  const todayIdx = now.getUTCDay();
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (endMin > startMin) return days.has(todayIdx) && nowMin >= startMin && nowMin < endMin;
  const yesterdayIdx = (todayIdx + 6) % 7;
  const continuesFromYesterday = days.has(yesterdayIdx) && nowMin < endMin;
  const startsToday = days.has(todayIdx) && nowMin >= startMin;
  return continuesFromYesterday || startsToday;
}
function clauseCoversNow(clause, now) {
  return clause.ranges.some(r => rangeCoversNow(clause.days, r.startMin, r.endMin, now));
}

// 이 절이 "오늘"과 조금이라도 관계있는지(오늘 시작하거나, 자정 넘겨 어제부터 이어지거나) —
// 하나도 없으면 오늘은 원래 쉬는 날이라는 뜻이라 "운영종료"로, 있는데 지금이 시간대 밖이면
// 마찬가지로 "운영종료"로 구분해서 보여준다(의미는 같지만 판단 근거가 다르다).
function clauseRelevantToday(clause, now) {
  const todayIdx = now.getUTCDay();
  if (clause.days.has(todayIdx)) return true;
  // 자정 넘겨 다음날로 이어지는 범위가 하나라도 있으면 어제 요일도 관련 있음.
  if (clause.ranges.some(r => r.endMin <= r.startMin)) {
    const yesterdayIdx = (todayIdx + 6) % 7;
    return clause.days.has(yesterdayIdx);
  }
  return false;
}

// 사용자 요청(2026-09-28): "점심과 저녁 사이" 같은 브레이크타임(예: "11:30-15:00,17:30-22:00")엔
// 오늘 영업 구간이 이미 시작했었고 아직 남은 구간도 있는데, 지금 어느 구간에도 안 걸치면 그냥
// "영업종료"로만 보여서 "폐업했나?" 오해를 살 수 있다 — 오늘 안에 이미 끝난 구간과 앞으로 시작할
// 구간이 둘 다 있으면(=오늘 하루 안의 틈) "브레이크타임"으로 구분해서 보여준다. 자정을 넘겨
// 다음날로 이어지는 구간(endMin<=startMin)은 "오늘 하루 안의 틈"이 아니므로 제외한다.
function isBreakTimeNow(parsed, now) {
  const todayIdx = now.getUTCDay();
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  let hasEarlierEndedToday = false;
  let hasLaterUpcomingToday = false;
  for (const c of parsed) {
    if (!c.days.has(todayIdx)) continue;
    for (const r of c.ranges) {
      if (r.endMin <= r.startMin) continue;
      if (r.endMin <= nowMin) hasEarlierEndedToday = true;
      if (r.startMin > nowMin) hasLaterUpcomingToday = true;
    }
  }
  return hasEarlierEndedToday && hasLaterUpcomingToday;
}

// 사용자 요청(2026-10-02): 업체검색에서 오전 8시 이후 ~ 오늘 영업 시작 전까지는 "영업종료"
// 대신 "영업준비중"(브레이크타임과 같은 주의색 배지)으로 구분한다 — 아직 문 열 시간이 안
// 됐을 뿐인데 "영업종료"로 뜨면 "폐업했나" 오해를 살 수 있다. 새벽(8시 이전)은 그대로
// "영업종료"로 둔다(사용자가 "오전 8시 이후로"라고 명시). 오늘 안에 이미 한 번 영업이
// 끝난 뒤의 새벽/야간은(hasEarlierEndedToday) 제외 — 그건 "오늘 영업 끝"이지 "준비중"이 아니다.
const PREP_TIME_START_MIN = 8 * 60;
function isPrepTimeNow(parsed, now) {
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (nowMin < PREP_TIME_START_MIN) return false;
  const todayIdx = now.getUTCDay();
  let hasEarlierEndedToday = false;
  let hasLaterUpcomingToday = false;
  for (const c of parsed) {
    if (!c.days.has(todayIdx)) continue;
    for (const r of c.ranges) {
      if (r.endMin <= r.startMin) continue;
      if (r.endMin <= nowMin) hasEarlierEndedToday = true;
      if (r.startMin > nowMin) hasLaterUpcomingToday = true;
    }
  }
  return !hasEarlierEndedToday && hasLaterUpcomingToday;
}

// 반환: "운영중" | "운영종료" | "상시운영" | "확인 필요" | "브레이크타임" | "영업준비중"
export function computeLiveOperatingStatus(hoursNote, now = nowInSingapore()) {
  if (!hoursNote) return "확인 필요";
  // "섬 공공구역 상시 접근", "공공 해변 상시 접근 가능", "호텔은 상시 운영"처럼 섬·해변·공원 등
  // 별도 개폐장 없이 항상 드나들 수 있는 곳은 "상시"라는 단어로 실제 데이터에 이미 명시돼 있다.
  if (hoursNote.includes("24시간") || hoursNote.includes("상시")) return "상시운영";

  const clauses = hoursNote.split(";").map(c => c.trim()).filter(Boolean);
  const parsed = clauses.flatMap(c => parseClause(c) || []);
  if (parsed.length === 0) return "확인 필요";

  const relevantToday = parsed.filter(c => clauseRelevantToday(c, now));
  if (relevantToday.length === 0) return "운영종료"; // 오늘 요일이 어느 절에도 없음 = 오늘 휴무

  if (relevantToday.some(c => clauseCoversNow(c, now))) return "운영중";
  if (isBreakTimeNow(parsed, now)) return "브레이크타임";
  if (isPrepTimeNow(parsed, now)) return "영업준비중";
  return "운영종료";
}

// 표시는 항상 월~일 순서로. getDay()(0=일)로 오늘을 찾을 땐 이 배열을 쓴다 — 상세화면
// (BusinessDetail.jsx)과 목록 카드(BizCard.jsx) 둘 다 같은 배열을 공유한다.
export const DAY_BY_INDEX = ["일", "월", "화", "수", "목", "금", "토"];

// 상세화면의 "오늘" 요일 하이라이트도 브라우저 로컬 타임존이 아니라 싱가포르 기준이어야
// 한다(new Date().getDay()를 직접 쓰면 다른 타임존 기기에서 어긋난다).
export function singaporeDayIndex() {
  return nowInSingapore().getUTCDay();
}

function openHoursToNoteString(openHours) {
  if (!openHours) return null;
  const parts = Object.entries(openHours)
    .filter(([, v]) => v && v.trim() && v.trim() !== "휴무")
    .map(([day, range]) => `${day} ${range.trim()}`);
  return parts.length > 0 ? parts.join("; ") : null;
}

// hoursNote(뭉뚱그린 한 줄 텍스트, "월 08:30-12:00; 화 ...")를 요일별 맵으로 흩어놓는다 —
// 업체검색 hoursNote는 실제 데이터를 전수 확인한 결과 전부 "요일 하나 + 시간대"만 절 단위로
// 들어있어(요일 구간·매일·평일 같은 표현 없음) 정규식 하나로 안전하게 쪼갤 수 있다.
function hoursNoteToMap(hoursNote) {
  const map = {};
  if (!hoursNote) return map;
  for (const raw of hoursNote.split(";").map(c => c.trim()).filter(Boolean)) {
    const m = raw.match(/^([일월화수목금토])\s+(.*)$/);
    if (m) map[m[1]] = m[2];
  }
  return map;
}

// openHours(요일별 구조화 데이터)를 hoursNote(뭉뚱그린 텍스트)보다 우선한다(사용자 결정:
// "hourNote보다 openHours를 우선으로") — 관리자 수정화면(BizEditScreen)이 openHours만
// 고치고 hoursNote는 그대로 둬서 최신 내용이 서로 어긋나는 경우가 있었다. openHours에 없는
// 요일만 hoursNote로 보충해서, 어느 한쪽만 있어도, 요일별로 서로 다른 요일만 채워져 있어도
// 전부 정확히 합쳐지게 한다.
export function mergedOpenHours(item) {
  const fromNote = hoursNoteToMap(item.hoursNote);
  const merged = {};
  for (const d of DAY_BY_INDEX) {
    const v = (item.openHours && item.openHours[d] && item.openHours[d].trim()) || fromNote[d];
    if (v) merged[d] = v;
  }
  return merged;
}

// localbiz 실효 운영상태 계산에 쓸 hoursNote 형식 텍스트 — 위에서 요일 우선순위대로 합친
// 결과를 computeLiveOperatingStatus가 읽는 "월 11:00-22:00; 화 11:00-22:00; ..." 형식으로
// 되돌린다. 목록 카드가 보여주는 "오늘 영업시간" 한 줄(아래 bizTodayHoursText)도 같은
// 합친 결과를 쓴다.
export function effectiveHoursNote(item) {
  return openHoursToNoteString(mergedOpenHours(item));
}

// 목록 카드(BizCard)가 보여주는 짧은 한 줄 — "오늘" 요일에 해당하는 시간대를 보여준다.
// 예전엔 hoursNote가 있으면 무조건 그 "첫 번째" 절(보통 월요일)을 그대로 보여줘서, 화요일에
// 봐도 "월 11:30-21:30"이 뜨는 문제가 있었다(사용자 신고: "대박은 왜 계속 월요일이야?
// 화요일이 벌써 됐는데?"). 요일별로 합친 맵(mergedOpenHours)에서 바로 오늘 값을 꺼내므로
// hoursNote/openHours 어느 쪽에서 왔든 항상 정확히 오늘 요일이 나온다.
export function bizTodayHoursText(item, now = nowInSingapore()) {
  const today = DAY_BY_INDEX[now.getUTCDay()];
  const todayRange = mergedOpenHours(item)[today];
  return todayRange ? `${today} ${todayRange}` : null;
}

// 게시글 하나의 "실효 운영상태"를 결정한다 — 화면에 보여줄 값은 항상 이 함수를 거친다.
export function getEffectiveOperatingStatus(item) {
  // 업체검색(localbiz)은 즐길거리처럼 세부카테고리로 대상을 제한할 필요 없이(전부 실제
  // 영업장이라 시간이 있으면 항상 의미가 있다), hoursNote 또는 openHours 중 있는 걸로
  // 계산한다. 폐업/임시휴관 같은 관리자 직접 지정 상태 개념은 localbiz엔 없다.
  if (item.cat === "localbiz") {
    const note = effectiveHoursNote(item);
    return note ? computeLiveOperatingStatus(note) : null;
  }
  if (item.cat !== "fun") return item.operatingStatus;
  // 관리자가 폐업/임시휴관으로 명시했으면 시간 정보가 있어도 무조건 그걸 보여준다.
  if (FUN_CLOSED_STATUSES.includes(item.operatingStatus)) return item.operatingStatus;
  // 상시 이용 가능한 성격의 4개 세부카테고리 중, 실제 운영시간 텍스트가 있는 항목만 자동 계산한다.
  // 그 외(기간 한정 전시 등 이벤트성 항목)는 관리자가 입력한 예정/진행중/종료를 그대로 쓴다.
  if (!HOURS_BASED_FUN_TYPES.includes(item.funType) || !item.hoursNote) return item.operatingStatus;
  return computeLiveOperatingStatus(item.hoursNote);
}

// 업체검색(localbiz)은 "운영중/운영종료"가 아니라 "영업중/영업종료"로 보여준다(사용자 요청) —
// 즐길거리(관광명소·공원 등)는 "운영"이 자연스럽지만, 실제 장사하는 가게는 "영업"이 더 맞는
// 표현이라서. 계산 로직(computeLiveOperatingStatus)은 즐길거리와 공유하므로 그대로 두고,
// localbiz 화면에서만 이 함수로 표시 문구만 바꿔치기한다.
export function bizOperatingStatusLabel(status, en = false) {
  if (en) {
    if (status === "운영중") return "Open now";
    if (status === "운영종료") return "Closed now";
    if (status === "상시운영") return "Always open";
    if (status === "확인 필요") return "Hours unclear";
    if (status === "브레이크타임") return "Break time";
    if (status === "영업준비중") return "Opening soon";
    return status;
  }
  if (status === "운영중") return "영업중";
  if (status === "운영종료") return "영업종료";
  if (status === "브레이크타임") return "브레이크타임";
  if (status === "영업준비중") return "영업준비중";
  return status;
}

// 표시 톤 — 배지 색을 정할 때 쓴다. normal(초록/청록, 평상시) / muted(회색, 지금은 닫혀있을
// 뿐 정상) / caution(주황, 확인이 필요함) / danger(빨강, 폐업·임시휴관).
export function operatingStatusTone(status) {
  if (status === "운영중" || status === "상시운영") return "normal";
  if (status === "운영종료") return "muted";
  if (FUN_CLOSED_STATUSES.includes(status)) return "danger";
  if (status === "확인 필요" || status === "브레이크타임" || status === "영업준비중") return "caution";
  return "normal"; // 예정/진행중 등 기존 이벤트성 상태는 그대로 정상 취급
}

// 영어 모드에서 영업시간 문구("일 휴무", "월-토 11:00-22:00; 일 휴무", "매일 10:00-22:00")를 영어로.
// 요일 글자는 구분자(공백·-·~·;·,·/·괄호 등) 사이에 단독으로 있을 때만 바꿔 "매일"·"공휴일" 같은 단어
// 안의 글자는 건드리지 않는다(단어 치환을 먼저 한다). 사전에 없는 한글은 그대로 남는다. RN과 동일.
const HOURS_DAY_EN = { 월: "Mon", 화: "Tue", 수: "Wed", 목: "Thu", 금: "Fri", 토: "Sat", 일: "Sun" };
const HOURS_WORDS_EN = [
  [/연중\s*무휴/g, "Open daily"], [/정기\s*휴무|휴무|휴점|휴관/g, "Closed"], [/브레이크\s*타임/g, "Break"],
  [/라스트\s*오더/g, "Last order"], [/공휴일/g, "Public holidays"], [/주말/g, "Weekends"], [/평일/g, "Weekdays"],
  [/매일/g, "Daily"], [/24\s*시간/g, "24 hours"], [/예약\s*필수|예약제/g, "By reservation"], [/영업\s*시간\s*확인\s*필요|운영\s*시간\s*확인\s*필요/g, "Check hours"],
];
export function localizeHoursText(text, en) {
  if (!text) return text || "";
  if (!en) return text;
  let t = text;
  for (const [re, rep] of HOURS_WORDS_EN) t = t.replace(re, rep);
  return t.replace(/(^|[\s;,(/~\-·])([월화수목금토일])(?=[\s;,)/~\-·:]|\d|$)/g, (_m, p, d) => p + HOURS_DAY_EN[d]);
}
