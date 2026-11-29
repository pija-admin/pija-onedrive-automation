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

현재(2026-11-29): 1·2단계 테스트 통과. 매일 갱신 워크플로 `pija-daily-update.yml` 추가.

## 매일 갱신 (`.github/workflows/pija-daily-update.yml`)
- 일정: 매일 23:00 UTC = **07:00 싱가포르**. GitHub에서 돌기 때문에 PC가 꺼져 있어도 된다(GitHub 예약은 몇 분~수십 분 늦게 시작될 수 있음).
- 두 워크북을 따로(병렬) 처리한다. 순서:
  1. OneDrive 원본 다운로드(+ 그 시점의 크기·수정시각·해시 기록). 인증 파일은 Claude 단계 전에 지운다.
  2. 즐길거리만: `close-ended` — 종료일이 지난 예정·진행중 행을 기존 관행대로 종료(종료·보관·비노출, 이력 사유 "종료일 경과에 따른 자동 종료").
  3. Claude Code가 그 워크북의 **00_README를 먼저 전부 읽고** 그 규칙대로 재검증·신규 발굴·이력·실행요약을 갱신(`prompts/daily-update.md`, `tools/render_prompt.py`). Claude는 `tools/xlsx_tool.py`로만 파일을 만질 수 있다.
  4. 안전 검사 `tools/guard_diff.py` — 서식 파일·README 시트·헤더·열 너비가 그대로인지, 행이 사라지지 않았는지. 하나라도 어기면 업로드하지 않는다.
  5. 원본이 그사이 바뀌지 않았으면 `Backup/auto/<날짜>/`에 이전 파일을 백업한 뒤 덮어쓴다. 사람이 그사이 고쳤으면 덮어쓰지 않고 `PIJA_Automation_Conflicts/`에만 저장하고 실패로 표시한다.
- 수동 실행: Actions > PIJA daily workbook update > Run workflow. `mode=test`(기본)는 `PIJA_Automation_Test/daily-…`에만 저장, `mode=live`는 원본 갱신.
- 필요한 시크릿: `PIJA_RCLONE_CONFIG`(있음), `CLAUDE_CODE_OAUTH_TOKEN`(터미널에서 `claude setup-token`으로 만든 값 — 없으면 예약 실행이 경고만 남기고 건너뜀).

## 서식을 지키는 방법 (`tools/xlsx_tool.py`)
openpyxl·SheetJS는 저장할 때 styles·sharedStrings·시트 XML을 통째로 다시 써서 열 너비·행 높이·줄바꿈·'숫자를 텍스트로 저장' 경고 끄기가 바뀔 수 있다. 이 도구는 표준 라이브러리만으로 **바뀐 셀이 있는 행만** 다시 쓰고 나머지 zip 항목은 바이트 그대로 둔다. 새 셀은 같은 열 기존 셀의 서식·타입(숫자/텍스트)을 따른다.
코드로 강제하는 README 규칙: admin_locked_fields 보호(평점·리뷰수·리뷰 링크만 예외), admin_locked_fields 열 쓰기 금지, 업체 리뷰수는 늘어날 때만 갱신, 08_삭제·재등록차단 업체 재등록 거부, canonical_key·키 중복 거부, 변경 칸마다 03_변경이력 자동 기록.
