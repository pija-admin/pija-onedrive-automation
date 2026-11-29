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

현재: 연결 및 읽기 테스트 대기 중. 예약 워크플로는 비활성 상태가 아니라 아직 생성되지 않았다.
