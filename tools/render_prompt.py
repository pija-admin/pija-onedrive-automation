#!/usr/bin/env python3
"""prompts/daily-update.md에 워크북별·실행 시각(슬롯)별 할 일을 채워 출력한다.
사용: render_prompt.py <localbiz|thingstodo> <workbook_path> <budget_min> [slot]
slot = 싱가포르 시각 13 / 19 / 1 / 7 (예약 실행), 없거나 all이면 전부(수동 실행).
하루(업체검색은 주 1회) 4번 실행에 일을 나눠 한 번에 구독 사용량 한도를 넘지 않게 한다(2026-11-30 사용자 결정)."""
import datetime as _dt
import sys

sys.stdout.reconfigure(encoding="utf-8")
kind, wb, budget = sys.argv[1], sys.argv[2], sys.argv[3]
slot = sys.argv[4] if len(sys.argv) > 4 else "all"
deadline = (_dt.datetime.now(_dt.timezone.utc) + _dt.timedelta(minutes=int(budget))).strftime("%Y-%m-%d %H:%M")

PHOTO_TASK = """**사진 (반드시 — 2026-11-30 사용자 요청: DB에 올릴 땐 꼭 사진도)** — README 15번.
   - 이번 실행에서 **신규 등록하는 모든 레코드**는 사진 후보 2~5개를 `work/photos.json`에 같이 넣어. 못 찾으면 등록은 하되 review_notes에 "사진 후보 못 찾음: <이유>"를 남겨.
   - 그리고 `work/no-photo.json`(앱 DB에 사진 없이 게시 중인 리스팅 목록 — Read로 열어)에서 위에서부터 **{N}건**의 사진 후보를 찾아 같은 `work/photos.json`에 추가해.
   - 사진 찾는 법: official_url이나 공식 홈페이지·공식 SNS를 WebFetch로 열어 대표 이미지(og:image, 본문 큰 사진)의 **이미지 파일 직접 URL**을 뽑아. 로고·아이콘·작은 썸네일·플레이스홀더는 빼."""

BIZ = {
    "reverify": """**기존 업체 재검증** (README 3·9-1·9-2·11·12·14·18번) — 02_업체검색마스터에서 lifecycle_status=영업중인 행을 last_verified가 오래된 순으로 **이번 실행 {Q_reverify}곳**.
   - 평점·리뷰수: google_maps_url(또는 review_site=tripadvisor면 google_review_url) 링크를 먼저 열어 읽어(18번). 리뷰수가 기존보다 클 때만 바뀜(도구가 강제).
   - 영업 여부·주소·전화·영업시간을 Google/공식 채널로 확인. 영업시간은 9-1·9-2번 형식(한글 요일, 24시간제, 월→일 순서).
   - 바뀐 값만 set + log. 바뀐 게 없어도 last_verified=오늘(11번).
   - 영업 중이 확인되면 google_verified_open_yn=Y·google_verified_at=오늘, 확인필요였던 행은 12번 기준을 다 채우면 lifecycle_status=영업중·publish_status=게시·release_gate=게시가능.
   - 폐업은 Google에 영구 폐업 표시 등 근거가 분명할 때만. 처리 방식은 13번과 기존 08_삭제·재등록차단 행의 관행을 그대로 따라(상태값 변경 + 차단 목록 행 추가, 물리 삭제 없음). 애매하면 확인필요 + review_notes(3번).""",
    "reverify_pending": """**확인필요 배치 재검증** (README 12-1번) — lifecycle_status=확인필요(google_verified_open_yn=N) 행을 last_verified가 오래된 순으로 **이번 실행 {Q_pending}곳**. 방법은 위 재검증과 같고, 영업이 확인되면 12번 기준을 다 채워 게시로 올려.""",
    "new": """**신규 업체 발굴** (README 1·2·3·5·6·7·9·10·12·15·17번) — 01_소스레지스트리 active_yn=Y 소스를 priority 순(P0→)으로, 특히 Google 검색·지도·뉴스·SNS로 최근 개업한 한인 대상 업체를 찾아 **이번 실행 {Q_new}곳**.
   - 등록 전 중복 확인: 이름·주소·전화로 `query --contains`해 보고(10번), 같은 업체면 신규 대신 기존 행 갱신. 08_삭제·재등록차단에 있으면 등록 금지(도구도 canonical_key로 막음).
   - Google로 실제 영업 중임을 확인한 것만 게시(12번), 아니면 보류 + 사유.
   - tagline_ko·summary_ko·summary_en은 9번 규칙(금지 문구 포함)대로. Google 평점·리뷰수도 같은 연산에서 같이 채워.
   - 음식점이면 확인 가능한 메뉴를 05_메뉴에 행으로(7번, menu_id는 기존 형식 `<entity_id>-M01`). 06_업체사진현황에도 기존 관행대로 행을 추가하고 photos_note에 사진 출처를 남겨(15번).""",
    "names": """**영어 이름 채우기** (2026-12-02 사용자 요청: 앱 영어 화면에 한국어 이름이 그대로 나옴) — title_en이 비어 있거나 title_ko와 사실상 같은(한글 그대로 복사된) 게시 행을 **이번 실행 {Q_names}곳**.
   - 공식 홈페이지·Google 지도·공식 SNS에 실제로 쓰는 영어 상호/행사명을 찾아 title_en에 set + log(사유: 영어 이름 보강). 지점명은 공식 표기대로(예: "Paris Baguette Changi Airport T4").
   - 번역해서 지어내지 마 — 공식 영어 이름을 확인 못 하면 그대로 두고 review_notes에 "영어 이름 확인 못 함"만 덧붙여.""",
    "sources": """**소스 기록** — 검색한 01_소스레지스트리 행의 last_crawled_at=오늘 등 기존 관행대로 갱신. 새 소스 후보는 등록하지 말고 04_실행요약 summary에 남겨(16번).""",
}
# 한 사이클(업체검색 = 토 13시~일 07시 주 1회) 전체 목표 → 4번 실행에 똑같이 나눔(2026-11-30 사용자 결정: 4등분해서 1등분씩).
# 재검증 60 → 200(2026-12-07 사용자 요청: 구글 별점이 계속 갱신되게 "재검증 자체를 일주일에 200개로").
BIZ_CYCLE = {"reverify": 200, "reverify_pending": 40, "new": 12, "photos": 60, "names": 100}

FUN = {
    "reverify": """**기존 레코드 재검증** (README 3·4·11·14·18번) — 종료가 아닌 행(진행중·예정·운영중·상시운영·임시휴관)만, last_verified가 오래된 순으로 **이번 실행 {Q_reverify}건**.
   - 공식 출처로 날짜·시간·가격·장소·운영상태·취소 여부 확인. 바뀐 값만 set + log, 바뀐 게 없어도 last_verified=오늘(11번).
   - 구글 평점·리뷰수·google_review_url 갱신(18번 형식, 다른 플랫폼 값은 review_notes에 출처 명시).""",
    "new": """**신규 발굴** (README 2·5·6·7·8·9·10·12·15·17·18번) — 01_소스레지스트리 active_yn=Y 소스를 priority 순(P0→P4)으로 검색해 진행 중·예정 행사와 새 명소를 **이번 실행 {Q_new}건**.
   - 이미 종료된 행사는 등록 금지(2번). 중복은 10번 기준으로 판단(이름·베뉴·날짜로 `query --contains`).
   - category는 6·7번(11개 중 하나), content_type 필수(8번), area는 17번 허용값만, summary_ko는 존댓말 120~180자(9·9-1번), summary_en 필수(9-2번), 평점은 같은 연산에서 같이(18번).
   - canonical_key·entity_id·record_kind는 기존 행 형식 그대로(PLACE|…/EVENT|…, SGA-/SEM-C- 접두어).
   - 공식 출처 + 필수값 완비면 게시(12번), 아니면 보류 + 사유.""",
    "deals": """**할인·무료행사 집중 수집** (README 7·8번, 2026-11-29 사용자 요청) — **이번 실행 {Q_deals}건**.
   - 대상: 지금 진행 중이거나 곧 시작하는 할인·1+1·선착순 바우처·쿠폰·회원혜택(content_type=프로모션형)과 누구나 갈 수 있는 무료 행사(free_status=Y).
     며칠짜리 짧은 혜택도 포함 — 종료일만 정확히 넣으면 지나면 자동 종료돼.
   - 소스: 01_소스레지스트리에서 categories·coverage·source_name에 할인/프로모션/Deal/무료/promotions/offers가 들어간 active_yn=Y 소스 전부를
     priority 순으로(슈퍼마켓·백화점·쇼핑몰·프랜차이즈·카드사·배달앱 공식 프로모션 페이지, 도서관·커뮤니티센터·국립공원·박물관 무료 행사 페이지 포함).
     딜 모음 매체(TheSmartLocal·Eatbook·SINGPromos 등)는 후보 발견용 — 날짜·조건·가격은 브랜드 공식 페이지나 공식 SNS로 확인한 것만 써(README 3·4번).
   - 다른 한인·현지 앱/사이트(예: eebsing)의 목록을 그대로 옮기지 마 — 원 출처(브랜드·주최자 공식 채널)에서 직접 확인해 우리 문장으로 써.
   - category는 7번 규칙(먹는 혜택=푸드, 사는 혜택=쇼핑, 참여형=이벤트, 대형행사=축제·행사), 조건(회원 전용·선착순·대상 지점)은 price_text·booking_policy에.""",
    "names": """**영어 이름 채우기** (2026-12-02 사용자 요청: 앱 영어 화면에 한국어 이름이 그대로 나옴) — title_en이 비어 있거나 title_ko와 사실상 같은(한글 그대로 복사된) 게시 행을 **이번 실행 {Q_names}곳**.
   - 공식 홈페이지·Google 지도·공식 SNS에 실제로 쓰는 영어 상호/행사명을 찾아 title_en에 set + log(사유: 영어 이름 보강). 지점명은 공식 표기대로(예: "Paris Baguette Changi Airport T4").
   - 번역해서 지어내지 마 — 공식 영어 이름을 확인 못 하면 그대로 두고 review_notes에 "영어 이름 확인 못 함"만 덧붙여.""",
    "sources": """**신규 소스** — 꾸준히 쓸 만한 공식 소스를 찾으면 16번 기준으로 01_소스레지스트리에 추가(active_yn=Y, crawl_status=신규). 검색한 소스는 last_crawled_at=오늘 등 기존 관행대로 갱신.""",
    "check": """**05_검증결과** — 기존 행 관행대로 오늘 실행의 점검 결과 행을 추가.""",
}
# 한 사이클(즐길거리 = 13시~다음날 07시 하루) 전체 목표 → 4번 실행에 똑같이 나눔.
FUN_CYCLE = {"reverify": 40, "new": 16, "deals": 32, "photos": 40, "names": 16}

LOCALBIZ_NOTES = """신규 행의 변경이력 change_type은 기존 관행대로 "신규 등록". 카테고리는 README 6번의 9개(앱과 같은 이름)만 써. 기존 행 카테고리를 일괄로 바꾸지는 마(재검증하다 명백히 틀린 것만 근거와 함께 고쳐). area는 README 17번 표준값(플래닝 에어리어 한글명).
범위는 싱가포르 + 조호바루(JB, 말레이시아 조호주 — 이스칸다르 푸테리·마운트 오스틴·부킷 인다·R&F몰 등 포함, 2026-12-07 사용자 요청). 조호 업체는 area="조호바루(JB)", 주소는 Google 지도 표기 그대로(우편번호·Johor 포함) — 지역·좌표는 동기화 단계가 주소로 자동 지정해. 신규 발굴 때 조호바루 한식당·한인 대상 업체도 함께 찾아(이미 DB에 수동 등록한 조호 한식당 12곳은 중복 확인 후 재검증 대상으로)."""
THINGSTODO_NOTES = """신규 행의 변경이력 change_type은 기존 관행대로 "ADD", 수정은 "UPDATE". category는 README 6번의 11개 값만 새로 써(기존에 섞여 있는 '한인주최행사' 같은 값은 새로 만들지 마). area는 17번 허용값 목록 밖의 값을 만들지 마 — 예외로 조호바루(JB, 말레이시아 조호주) 행사·명소는 area="조호바루(JB)"(2026-12-07 사용자 요청: 즐길거리 범위에 조호바루 포함). 신규 발굴·할인 수집 때 레고랜드·데사루·JB 시내 행사 등 싱가포르에서 다녀오기 좋은 조호 행사·명소도 함께 찾아."""

if kind == "localbiz":
    blocks, cycle, notes, label, fname = BIZ, BIZ_CYCLE, LOCALBIZ_NOTES, "업체검색", "PIJA_LocalBiz_Automation.xlsx"
    every, last_only = ["new", "reverify", "reverify_pending", "names"], ["sources"]
else:
    blocks, cycle, notes, label, fname = FUN, FUN_CYCLE, THINGSTODO_NOTES, "즐길거리", "PIJA_ThingsToDo_Automation.xlsx"
    every, last_only = ["deals", "new", "reverify", "names"], ["sources", "check"]
manual = slot not in ("13", "19", "1", "7")
part = 1 if manual else 4                      # 수동 실행은 사이클 전체, 예약은 4분의 1
q = {k: max(1, -(-v // part)) for k, v in cycle.items()}
keys = every + (last_only if (manual or slot == "7") else [])
lines = []
if kind == "thingstodo":
    lines.append("0. 워크플로가 이미 `close-ended`로 종료일이 지난 행을 종료 처리(종료·보관·비노출)하고 시작일이 된 예정 행을 진행중으로 바꿔 뒀어 — 다시 하지 마.")
for i, k in enumerate(keys, 1):
    t = blocks[k]
    for name, n in q.items():
        t = t.replace("{Q_" + name + "}", str(n))
    lines.append(f"{i}. {t}")
lines.append(f"{len(keys) + 1}. " + PHOTO_TASK.replace("{N}", str(q["photos"])))
order = {"13": "1/4", "19": "2/4", "1": "3/4", "7": "4/4(마지막)"}
clock = {"13": "14:33", "19": "20:33", "1": "02:33", "7": "08:33"}  # 2026-12-03 일정(슬롯 이름은 그대로)
when = "수동 실행 — 사이클 전체 분량" if manual else f"싱가포르 {clock.get(slot, slot)}, 사이클의 {order[slot]}"
tasks = (f"이번 실행({when}) 할당량은 아래 숫자만큼이야. 채우면 끝내(ALL_DONE). "
         + ("이번이 사이클 마지막이라 소스 기록·검증결과도 맡아." if slot == "7" else "")
         + "\n" + "\n".join(lines))

tpl = open("prompts/daily-update.md", encoding="utf-8").read()
for k, v in {"{{WORKBOOK}}": wb, "{{KIND}}": label, "{{FILENAME}}": fname, "{{TASKS}}": tasks,
             "{{KIND_NOTES}}": notes, "{{BUDGET_MIN}}": budget, "{{DEADLINE_UTC}}": deadline}.items():
    tpl = tpl.replace(k, v)
print(tpl)
