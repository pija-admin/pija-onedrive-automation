/* ---------- 업체검색 권역 ----------
   1순위: 좌표를 역지오코딩한 싱가포르 "플래닝 에어리어"(부킷판장·베독·오차드 등) — 가장 세밀함
   2순위: 주소 우편번호 앞 2자리 → 표준 우편 구역(D01~D28) 그룹
   scripts/reassign-biz-districts.mjs 참고. loc 문자열은 한글 지역명 하나로 저장한다. */

// Photon 역지오코딩 properties.district(=플래닝 에어리어, 영문) → 한글 지역명
export const SG_AREA_KO = {
  "Downtown Core": "래플스플레이스", "Marina East": "마리나이스트", "Marina South": "마리나베이",
  "Museum": "브라스바사", "Newton": "뉴튼", "Orchard": "오차드", "Outram": "탄종파가·차이나타운",
  "River Valley": "리버밸리", "Rochor": "로처", "Singapore River": "클락키",
  "Straits View": "마리나베이", "Tanglin": "탕린",
  "HarbourFront": "하버프론트", "Telok Blangah": "텔록블랑아", "Alexandra": "알렉산드라",
  "Bishan": "비샨", "Bukit Merah": "부킷메라", "Bukit Timah": "부킷티마", "Geylang": "게일랑",
  "Kallang": "칼랑", "Marine Parade": "마린퍼레이드", "Novena": "노비나", "Queenstown": "퀸스타운",
  "Southern Islands": "센토사·남부섬", "Toa Payoh": "토아파요",
  "Bedok": "베독", "Changi": "창이", "Changi Bay": "창이", "Pasir Ris": "파시르리스",
  "Paya Lebar": "파야레바", "Tampines": "탬피니스",
  "Central Water Catchment": "중앙집수구역", "Lim Chu Kang": "림추캉", "Mandai": "만다이",
  "Sembawang": "셈바왕", "Simpang": "셈바왕", "Sungei Kadut": "크란지", "Woodlands": "우드랜즈", "Yishun": "이순",
  "Ang Mo Kio": "앙모키오", "Hougang": "호우강", "North-Eastern Islands": "북동부섬",
  "Punggol": "펀골", "Seletar": "셀레타", "Sengkang": "셍캉", "Serangoon": "세랑군",
  "Boon Lay": "분레이", "Bukit Batok": "부킷바톡", "Bukit Panjang": "부킷판장",
  "Choa Chu Kang": "초아추캉", "Clementi": "클레멘티", "Jurong East": "주롱이스트",
  "Jurong West": "주롱웨스트", "Pioneer": "파이오니어", "Tengah": "텡아", "Tuas": "투아스",
  "Western Islands": "서부섬", "Western Water Catchment": "서부집수구역",
};
export const SG_AREA_EN = Object.fromEntries(Object.entries(SG_AREA_KO).map(([en, ko]) => [ko, en]));

// 표준 우편 구역(우편번호 앞 2자리 sector → 구역) — 역지오코딩 실패 시 폴백
export const BIZ_DISTRICTS = [
  { code: "D01", ko: "래플스플레이스·마리나", en: "Raffles Place / Marina", sectors: ["01", "02", "03", "04", "05", "06"] },
  { code: "D02", ko: "탄종파가·차이나타운", en: "Tanjong Pagar / Chinatown", sectors: ["07", "08"] },
  { code: "D03", ko: "알렉산드라·커먼웰스", en: "Alexandra / Commonwealth", sectors: ["14", "15", "16"] },
  { code: "D04", ko: "하버프론트·텔록블랑아", en: "Harbourfront / Telok Blangah", sectors: ["09", "10"] },
  { code: "D05", ko: "부오나비스타·웨스트코스트", en: "Buona Vista / West Coast", sectors: ["11", "12", "13"] },
  { code: "D06", ko: "시티홀·클락키", en: "City Hall / Clarke Quay", sectors: ["17"] },
  { code: "D07", ko: "비치로드·부기스", en: "Beach Road / Bugis", sectors: ["18", "19"] },
  { code: "D08", ko: "파러파크·리틀인디아", en: "Farrer Park / Little India", sectors: ["20", "21"] },
  { code: "D09", ko: "오차드·리버밸리", en: "Orchard / River Valley", sectors: ["22", "23"] },
  { code: "D10", ko: "탕린·홀랜드·부킷티마", en: "Tanglin / Holland / Bukit Timah", sectors: ["24", "25", "26", "27"] },
  { code: "D11", ko: "뉴튼·노비나", en: "Newton / Novena", sectors: ["28", "29", "30"] },
  { code: "D12", ko: "발레스티어·토아파요", en: "Balestier / Toa Payoh", sectors: ["31", "32", "33"] },
  { code: "D13", ko: "맥퍼슨·포통파시르", en: "Macpherson / Potong Pasir", sectors: ["34", "35", "36", "37"] },
  { code: "D14", ko: "게일랑·파야레바", en: "Geylang / Paya Lebar", sectors: ["38", "39", "40", "41"] },
  { code: "D15", ko: "이스트코스트·마린퍼레이드", en: "East Coast / Marine Parade", sectors: ["42", "43", "44", "45"] },
  { code: "D16", ko: "베독·어퍼이스트코스트", en: "Bedok / Upper East Coast", sectors: ["46", "47", "48"] },
  { code: "D17", ko: "창이·로양", en: "Changi / Loyang", sectors: ["49", "50", "81"] },
  { code: "D18", ko: "파시르리스·탬피니스", en: "Pasir Ris / Tampines", sectors: ["51", "52"] },
  { code: "D19", ko: "호우강·펀골·셍캉", en: "Hougang / Punggol / Sengkang", sectors: ["53", "54", "55", "82"] },
  { code: "D20", ko: "앙모키오·비샨", en: "Ang Mo Kio / Bishan", sectors: ["56", "57"] },
  { code: "D21", ko: "어퍼부킷티마·클레멘티파크", en: "Upper Bukit Timah / Clementi Park", sectors: ["58", "59"] },
  { code: "D22", ko: "주롱·분레이", en: "Jurong / Boon Lay", sectors: ["60", "61", "62", "63", "64"] },
  { code: "D23", ko: "부킷판장·초아추캉", en: "Bukit Panjang / Choa Chu Kang", sectors: ["65", "66", "67", "68"] },
  { code: "D24", ko: "림추캉·텡아", en: "Lim Chu Kang / Tengah", sectors: ["69", "70", "71"] },
  { code: "D25", ko: "우드랜즈·애드미럴티", en: "Woodlands / Admiralty", sectors: ["72", "73"] },
  { code: "D26", ko: "만다이·어퍼톰슨", en: "Mandai / Upper Thomson", sectors: ["77", "78"] },
  { code: "D27", ko: "셈바왕·이순", en: "Sembawang / Yishun", sectors: ["75", "76"] },
  { code: "D28", ko: "셀레타·요추캉", en: "Seletar / Yio Chu Kang", sectors: ["79", "80"] },
];

export const BIZ_DISTRICT_ONLINE = "온라인·방문서비스";
export const BIZ_DISTRICT_OVERSEAS = "해외";
// 조호(JB) 업체·장소는 "해외"와 따로(2026-12-06 사용자 요청: JB도 지도로)
export const BIZ_DISTRICT_JB = "조호바루(JB)";

const SECTOR_TO_DISTRICT = {};
for (const d of BIZ_DISTRICTS) for (const s of d.sectors) SECTOR_TO_DISTRICT[s] = d;
export function districtFromPostal(postal) {
  const m = String(postal || "").match(/(\d{6})/);
  if (!m) return null;
  const d = SECTOR_TO_DISTRICT[m[1].slice(0, 2)];
  return d ? d.ko : null;
}

// loc 문자열 → 영어 라벨 (SearchScreen·BizScreen에서 en 토글 시). 못 찾으면 원본 그대로.
const KO_TO_EN = {};
for (const [ko, en] of Object.entries(SG_AREA_EN)) KO_TO_EN[ko] = en;
for (const d of BIZ_DISTRICTS) KO_TO_EN[d.ko] = d.en;
KO_TO_EN[BIZ_DISTRICT_ONLINE] = "Online / Home Visit";
KO_TO_EN[BIZ_DISTRICT_OVERSEAS] = "Overseas";
KO_TO_EN[BIZ_DISTRICT_JB] = "Johor Bahru (JB)";
export const bizLocLabel = (loc, en) => (en ? (KO_TO_EN[loc] || loc) : loc);

// 업체 대문 "권역" 표시용 — 한글·영어 병기("노비나 (Novena)"). 영어명이 없거나 같으면 한쪽만.
export const bizLocLabelBoth = (loc, en) => {
  const eng = KO_TO_EN[loc];
  if (!eng || eng === loc) return en ? eng || loc : loc;
  // 영어 모드는 영어만, 한글 모드는 "노비나 (Novena)" 병기.
  return en ? eng : `${loc} (${eng})`;
};

// 정렬용: 지역명 → 대략 서→동, 중심→외곽 순으로. 온라인/해외는 맨 뒤.
const AREA_ORDER = [
  "래플스플레이스", "래플스플레이스·마리나", "마리나베이", "마리나이스트", "클락키", "싱가포르강·클락키", "시티홀·클락키",
  "탄종파가·차이나타운", "브라스바사",
  "비치로드·부기스", "로처", "파러파크·리틀인디아",
  "오차드·리버밸리", "오차드", "리버밸리", "뉴튼", "뉴튼·노비나", "노비나", "탕린", "탕린·홀랜드·부킷티마",
  "부킷티마", "어퍼부킷티마·클레멘티파크",
  "부킷메라", "하버프론트", "하버프론트·텔록블랑아", "텔록블랑아", "퀸스타운", "알렉산드라", "알렉산드라·커먼웰스",
  "부오나비스타·웨스트코스트", "클레멘티", "주롱이스트", "주롱웨스트", "주롱·분레이", "분레이", "파이오니어", "투아스", "텡아", "림추캉·텡아",
  "부킷바톡", "부킷판장", "초아추캉", "부킷판장·초아추캉",
  "우드랜즈", "우드랜즈·애드미럴티", "크란지", "만다이", "만다이·어퍼톰슨", "셈바왕", "셈바왕·이순", "이순", "셀레타", "셀레타·요추캉",
  "앙모키오", "앙모키오·비샨", "비샨", "토아파요", "발레스티어·토아파요",
  "세랑군", "호우강", "셍캉", "펀골", "호우강·펀골·셍캉",
  "칼랑", "게일랑", "게일랑·파야레바", "파야레바", "맥퍼슨·포통파시르",
  "마린퍼레이드", "이스트코스트·마린퍼레이드", "베독", "베독·어퍼이스트코스트",
  "파시르리스", "탬피니스", "파시르리스·탬피니스", "창이", "창이·로양",
  "센토사·남부섬",
];
export function sortAreaLocs(locs) {
  const idx = (l) => {
    const i = AREA_ORDER.indexOf(l);
    if (i >= 0) return i;
    if (l === BIZ_DISTRICT_JB) return 890;
    if (l === BIZ_DISTRICT_ONLINE) return 900;
    if (l === BIZ_DISTRICT_OVERSEAS) return 901;
    return 800;
  };
  return [...locs].sort((a, b) => idx(a) - idx(b) || String(a).localeCompare(String(b), "ko"));
}
