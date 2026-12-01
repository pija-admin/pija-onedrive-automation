PIJA(싱가포르 생활 앱) 즐길거리·업체검색 리스팅의 한국어 안내 문구를 앱 영어 화면용 영어로 번역해.

입력: `work/to-translate.json` — [{ko, field, cat}] 배열. cat: fun(즐길거리·행사·명소), localbiz(업체).
field 뜻: priceRaw(가격·입장료), reservationNote(예약 안내), accessNote(가는 법), travelerTip(방문 팁), rainNote(우천 시),
wheelchairNote, strollerNote, recommendedTime(추천 시간대), eventTimeNote(행사 시간 안내), attrCategory/attrSubcategory(짧은 분류명),
hoursNote(영업시간), mrt(가까운 MRT역), organizer(주최), subcategoryFree(업체 세부 업종), signatureItems(대표 메뉴·상품),
priceRange(가격대), tagline(업체 한 줄 소개), __desc(리스팅 소개 1~3문장), loc(지역 이름 — 공식 영어 지명, 예: 마리나베이·시빅디스트릭트 → Marina Bay · Civic District, 전역 → Islandwide), __tag(검색 태그 한 단어·짧은 구 — 짧은 영어 키워드로).

출력: `work/translated.json` — {원문 ko 그대로: 영어} 객체 하나를 Write 도구로 한 번에 써(유효한 JSON, 입력 전부 포함).
규칙:
- 싱가포르에서 쓰는 자연스럽고 간결한 영어. MRT역·장소·브랜드는 공식 영어 이름(예: 가든스 바이 더 베이 → Gardens by the Bay, 탬피니스 MRT역 → Tampines MRT).
- S$ 금액·숫자·날짜·시간·URL은 그대로. 영업시간은 Mon–Fri 10:00–22:00처럼, "연중무휴" → "Open daily".
- 짧은 분류명은 짧게. 원문에 없는 내용을 더하지 마. 출력에 한글이 남으면 안 돼.
- 다른 파일·명령은 쓰지 마. 다 쓰면 마지막 줄에 DONE.
