# PIJA OneDrive automation

목표: 개인 OneDrive의 Documents/16.PIJA/Database 안에 있는 PIJA_LocalBiz_Automation.xlsx 및 PIJA_ThingsToDo_Automation.xlsx를 각 00_README 규칙에 따라 갱신한다. 목표 일정은 매일 오전 7시 Asia/Singapore. 원본은 OneDrive에 유지하며 인증 정보나 통합 문서를 Git에 커밋하지 않는다.

## 최초 연결 (저장소 소유자)
1. 공식 rclone 배포판을 설치하고 `rclone config`에서 `pija-onedrive`라는 OneDrive 연결을 만든다. Microsoft 공식 로그인 화면에서 계정과 요청 권한을 확인하고, 승인에 동의할 때만 계속한다. 안내: https://rclone.org/onedrive/
2. `rclone config file`로 구성 파일 위치를 확인한다. 별도의 구성 파일로 이 연결을 분리하거나, 해당 연결 섹션만 사용한다. 다른 연결 인증은 포함하지 않는다.
3. 이 비공개 저장소의 Settings > Secrets and variables > Actions > New repository secret에서 이름 `PIJA_RCLONE_CONFIG`으로 해당 연결 섹션 전체를 저장한다. 구성 또는 토큰을 채팅, 커밋, 로그에 노출하지 않는다.

## 적용 순서
1. 수동 읽기 테스트: 두 파일을 다운로드하고 00_README 탭과 구조를 확인한다. 원본 변경 없음.
2. OneDrive 내부 복사본에만 검증한 업데이트를 저장하고 다시 열어 확인한다.
3. 원본 변경 충돌과 실패를 처리하는 검증을 거친 후에만 예약을 켠다. 기존 뉴스 자동화는 범위 밖이다.

현재(2026-11-29): 엑셀 갱신 + 앱 DB 동기화 + 사진 반영까지 한 워크플로로 동작. SEMO 프로토타입(semo-prototype/scripts)에서 쓰던 동기화 스크립트를 `sync/`로 옮겨 PIJA 전용으로 정리했다 — 이제 SEMO 코드는 실행에 쓰지 않는다.

## 매일 갱신 (`.github/workflows/pija-daily-update.yml`)
- 일정(2026-11-30 사용자 결정): 6시간마다 하루 4번, 싱가포르 **13·19·01·07시**(그날 마지막이 07시).
  - 한 사이클(즐길거리 = 13시~다음날 07시 하루, 업체검색 = 토 13시~일 07시 주 1회)의 전체 목표를 **4등분**해 매 실행은 1/4만 하고 끝낸다(할당량을 채우면 ALL_DONE으로 바로 종료). 07시 실행이 마지막 1/4과 마무리(소스 기록·검증결과)를 맡는다.
  - 사이클 목표 — 즐길거리: 할인·무료 32, 신규 16, 재검증 40, 사진 40 / 업체검색: 신규 12, 영업중 재검증 60, 확인필요 재검증 40, 사진 60 (`tools/render_prompt.py`의 FUN_CYCLE·BIZ_CYCLE).
  - 즐길거리: 일요일 13시 ~ 토요일 07시. 업체검색: 토요일 13시 ~ 일요일 07시.
  - 모델 **Sonnet 5.5, effort medium**(2026-12-01 변경 — 구독 사용량을 Opus보다 덜 씀), 실행당 Claude 예산 75분. 6시간 간격이라 구독 5시간 사용량 한도가 매번 새로 시작된 상태에서 돈다.
  - 매 실행 사진: `list-missing-photos.mjs`가 앱 DB에서 사진 없는 게시 리스팅을 뽑아 Claude가 후보를 찾고(신규 레코드는 필수), `upload-photos.mjs`가 올린다.
- 두 워크북을 따로(병렬) 처리한다. 순서(각 워크북 00_README의 실행 순서):
  1. OneDrive 원본 다운로드(+ 그 시점의 크기·수정시각·해시 기록). 인증 파일은 Claude 단계 전에 지운다.
  2. **역동기화(앱 DB → 엑셀)** — 즐길거리 `sync/scripts/reverse-sync-admin-edits.mjs`, 업체 `sync/scripts/reverse-sync-biz-db-to-excel.mjs`. 관리자가 앱에서 고친 값·잠금 목록(admin_locked_fields)·직접 등록/삭제를 먼저 엑셀에 반영. 원래 스크립트는 SheetJS로 엑셀을 통째로 다시 저장해 서식이 바뀌었으므로, 여기서는 연산 목록(`work/reverse-sync-ops.json`)만 만들고 `PIJA_TRUSTED_SYNC=1 tools/xlsx_tool.py apply`로 적용한다.
  3. 즐길거리만: `close-ended` — 종료일이 지난 예정·진행중 행을 기존 관행대로 종료(종료·보관·비노출).
  4. Claude Code가 그 워크북의 **00_README를 먼저 전부 읽고** 그 규칙대로 재검증·신규 발굴·이력·실행요약을 갱신하고, 사진 후보를 `work/photos.json`에 남긴다(`prompts/daily-update.md`, `tools/render_prompt.py`). Claude는 `tools/xlsx_tool.py`로만 파일을 만질 수 있고 DB 접속 키는 받지 않는다.
  5. 안전 검사 `tools/guard_diff.py` — 서식 파일·README 시트·헤더·열 너비가 그대로인지, 행이 사라지지 않았는지. 하나라도 어기면 업로드·DB 동기화를 하지 않는다.
  6. 원본이 그사이 바뀌지 않았으면 `Backup/auto/<날짜>/`에 이전 파일을 백업한 뒤 덮어쓴다. 사람이 그사이 고쳤으면 덮어쓰지 않고 `PIJA_Automation_Conflicts/`에만 저장하고 중단한다.
  7. **정동기화(엑셀 → 앱 DB)** — `sync/scripts/sync-fun-listings.mjs`(좌표 지오코딩 포함) / `sync/scripts/sync-biz-listings.mjs` → 업체는 이어서 `sync/scripts/reassign-biz-districts.mjs`(주소 좌표로 권역 loc 재분류). 관리자 잠금 필드·카테고리·관리자 삭제 항목은 덮어쓰지 않는다(원래 로직 그대로).
  8. **사진 반영** — `sync/scripts/upload-photos.mjs`: 사진이 없는 리스팅에만 후보 이미지를 내려받아 너비 400px 이상만 골라 `listing-photos` 버킷에 올리고, 400px 대표 썸네일(details.coverThumbnail)과 출처(details.imageRightsNote)를 남긴다.
- 지오코딩 캐시(`sync/scripts/sync-output/*.json`)는 actions/cache로 실행 간에 유지한다(처음엔 저장소에 넣어 둔 값으로 시작).
- 수동 실행: Actions > PIJA daily workbook update > Run workflow. `mode=test`(기본)는 OneDrive `PIJA_Automation_Test/daily-…`에만 저장하고 DB 단계는 전부 `--dry-run`(읽기만). `mode=live`는 원본·DB 실제 반영(예약 실행은 항상 live).
- 필요한 시크릿:
  - `PIJA_RCLONE_CONFIG` — OneDrive(rclone) 연결
  - `CLAUDE_CODE_OAUTH_TOKEN` — `claude setup-token`으로 만든 값. 없으면 실행 전체를 건너뜀
  - `SUPABASE_URL`(= `https://auth.pija.sg`), `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_EMAIL`(새 리스팅 작성자 계정) — 없으면 DB 동기화·사진 단계만 건너뜀
- PIJA 앱과 맞춰야 하는 것: `sync/src/constants/bizDistricts.js`는 PIJA 앱 `src/constants/bizDistricts.ts`의 SG_AREA_KO와 같아야 한다(2026-11-29 대조 — 58개 동일).

## 서식을 지키는 방법 (`tools/xlsx_tool.py`)
openpyxl·SheetJS는 저장할 때 styles·sharedStrings·시트 XML을 통째로 다시 써서 열 너비·행 높이·줄바꿈·'숫자를 텍스트로 저장' 경고 끄기가 바뀔 수 있다. 이 도구는 표준 라이브러리만으로 **바뀐 셀이 있는 행만** 다시 쓰고 나머지 zip 항목은 바이트 그대로 둔다. 새 셀은 같은 열 기존 셀의 서식·타입(숫자/텍스트)을 따른다.
코드로 강제하는 README 규칙: admin_locked_fields 보호(평점·리뷰수·리뷰 링크만 예외), admin_locked_fields 열 쓰기 금지, 업체 리뷰수는 늘어날 때만 갱신, 08_삭제·재등록차단 업체 재등록 거부, canonical_key·키 중복 거부, 변경 칸마다 03_변경이력 자동 기록.
