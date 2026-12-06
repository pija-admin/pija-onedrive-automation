// 싱가포르 주소 → 좌표. 1) 주소에 6자리 우편번호가 있으면 OneMap 우편번호 검색(건물 단위로 정확),
// 2) 없으면 OneMap 주소/건물명 검색, 3) 그래도 없으면 Photon(OSM). 싱가포르 밖이거나 섬 중심점
// 같은 뭉뚱그린 결과는 버린다. 결과는 sync-output/geocode-sg-cache.json에 캐시.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CACHE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "sync-output");
const CACHE = join(CACHE_DIR, "geocode-sg-cache.json");
let cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf-8")) : {};
const save = () => { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(CACHE, JSON.stringify(cache, null, 1)); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// 조호(JB·이스칸다르·레고랜드·데사루 앞) — 2026-12-06 사용자 요청 "JB도 지도로". 앱 지도 범위(leafletBridge PIJA_BOUNDS)와 맞춘다.
const inJohor = (c) => c && c.lat > 1.25 && c.lat < 1.8 && c.lng > 103.3 && c.lng < 104.5;
export const JOHOR_RE = /johor|iskandar|nusajaya|medini|puteri harbour|desaru|kulai|pasir gudang|skudai|mount austin|bJBb|조호|malaysia|말레이시아/i;
const inSg = (c) => c && c.lat > 1.15 && c.lat < 1.48 && c.lng > 103.55 && c.lng < 104.1;
// OneMap/Photon이 "Singapore"만 맞췄을 때 돌려주는 섬 중심 근처 — 위치 정보로 쓸 수 없다.
const isVague = (c) => Math.abs(c.lat - 1.3521) < 0.01 && Math.abs(c.lng - 103.8198) < 0.01;

async function getJson(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "pija-automation/1.0" }, signal: AbortSignal.timeout(15000) });
      if (res.status === 429 || res.status >= 500) { await sleep(2500 * (attempt + 1)); continue; }
      if (!res.ok) return null;
      return await res.json();
    } catch { await sleep(1500 * (attempt + 1)); }
  }
  return null;
}

async function oneMap(q) {
  const j = await getJson(`https://www.onemap.gov.sg/api/common/elastic/search?searchVal=${encodeURIComponent(q)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`);
  const r = j?.results?.[0];
  if (!r) return null;
  const c = { lat: Number(r.LATITUDE), lng: Number(r.LONGITUDE) };
  return inSg(c) && !isVague(c) ? c : null;
}

// OneMap 검색 API가 토큰 없이 "Unauthorized"를 돌려주게 바뀐 뒤(2026-12 확인) 우편번호 → 좌표는 Nominatim(OSM) 우편번호 검색으로.
// 이용 조건: 초당 1건 이하 + User-Agent 필수.
async function nominatimPostal(postal) {
  await sleep(1100);
  const j = await getJson(`https://nominatim.openstreetmap.org/search?postalcode=${postal}&country=sg&format=json&limit=1`);
  const r = Array.isArray(j) ? j[0] : null;
  if (!r) return null;
  const c = { lat: Number(r.lat), lng: Number(r.lon) };
  return inSg(c) && !isVague(c) ? c : null;
}

async function photon(q) {
  const j = await getJson(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&lang=en&bbox=103.55,1.15,104.1,1.48`);
  const g = j?.features?.[0]?.geometry?.coordinates;
  if (!Array.isArray(g)) return null;
  const c = { lat: g[1], lng: g[0] };
  return inSg(c) && !isVague(c) ? c : null;
}

async function photonJohor(q) {
  const j = await getJson(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&lang=en&bbox=103.3,1.25,104.5,1.8`);
  const f = j?.features?.[0];
  const g = f?.geometry?.coordinates;
  if (!Array.isArray(g) || f?.properties?.countrycode !== "MY") return null; // 말레이시아 결과만
  const c = { lat: g[1], lng: g[0] };
  return inJohor(c) ? c : null;
}

// address: 영문 주소(필수에 가까움), name: 장소/행사명(보조 검색어)
export async function geocodeSg(address, name) {
  const key = `${address || ""}|${name || ""}`;
  if (key in cache) return cache[key];
  let out = null;
  // 조호 주소는 OneMap(싱가포르 전용) 대신 Photon(OSM)을 조호 범위로 — 전체 주소 → 쉼표 앞 덩어리 → 이름+Johor 순
  if (JOHOR_RE.test(`${address || ""} ${name || ""}`) && !/bsingapore\s*\d{6}b/i.test(address || "")) {
    out = (address && (await photonJohor(address) || await photonJohor(address.split(",").slice(0, 2).join(",")))) || (name && await photonJohor(`${name} Johor`)) || null;
    cache[key] = out;
    save();
    await sleep(150);
    return out;
  }
  const postal = (address || "").match(/\b(\d{6})\b/)?.[1];
  if (postal) out = await oneMap(postal) || await nominatimPostal(postal);
  if (!out && address && !/^singapore\b|virtual|online|islandwide|various/i.test(address.trim())) {
    // "24 Sentosa Gateway, Singapore 098137"처럼 쉼표 앞 첫 덩어리가 OneMap 검색에 가장 잘 맞는다.
    out = await oneMap(address.split(",")[0].trim()) || await photon(address);
  }
  if (!out && name) out = await photon(`${name} Singapore`);
  cache[key] = out;
  save();
  await sleep(150);
  return out;
}
