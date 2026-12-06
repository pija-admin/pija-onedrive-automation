import { formatRelativeTime } from "./date.js";

export function normalizeFunListingFromDb(row) {
  const d = row.details || {};
  // updated_at은 조회수 증가처럼 실제 "수정"이 아닌 부수 효과에도 갱신되므로, 목록 정렬/"n분 전"
  // 표시에는 실제 내용을 저장할 때만 갱신되는 content_updated_at을 쓴다.
  const updatedAtMs = row.content_updated_at ? new Date(row.content_updated_at).getTime()
    : row.updated_at ? new Date(row.updated_at).getTime() : null;
  const createdAtMs = row.created_at ? new Date(row.created_at).getTime() : null;
  return {
    ...d,
    id: row.id,
    cat: row.cat,
    sellerId: row.seller_id,
    title: row.title,
    titleEn: row.title_en ?? "",
    desc: row.description ?? "",
    price: row.price ?? d.priceRaw ?? "",
    free: row.free,
    loc: row.loc,
    address: row.address ?? "",
    status: row.status,
    reservedUntil: row.reserved_until ? new Date(row.reserved_until).getTime() : null,
    emoji: row.emoji,
    photos: row.photos ?? [],
    views: row.views ?? 0,
    likes: row.likes ?? 0,
    // listings-bookmark-count-sync.sql의 트리거가 bookmarks 테이블 증감마다 실시간으로
    // 정확히 유지해주는 실제 DB 집계 — 예전엔 이 값 자체가 없어서 handleToggleBookmark가
    // 세션 안에서만 로컬로 +1/-1 하다가 새로고침하면 0으로 리셋되는 숨은 버그였다.
    bookmarkCount: row.bookmark_count ?? 0,
    // 정보공유(community) 카드의 "댓글 수" 배지(CommunityRow.jsx의 p.chats) — 같은 이유로
    // listings-comment-count-sync.sql 트리거가 유지하는 실제 DB 집계로 채운다.
    chats: row.comment_count ?? 0,
    // 종료일 없이 시작일만 있는 행사(마감 미확정)는 eventEnd를 시작일로 채워
    // "eventStart ~ undefined" 같은 표시를 막는다.
    eventStart: row.event_start,
    eventEnd: row.event_end || row.event_start,
    eventStartRaw: row.event_start ? new Date(row.event_start).getTime() : null,
    eventEndRaw: row.event_end ? new Date(row.event_end).getTime() : (row.event_start ? new Date(row.event_start).getTime() : null),
    seller: d.sellerNickname ?? "pija Chef",
    temp: d.temp ?? 36.5,
    updatedAt: updatedAtMs,
    createdAt: createdAtMs,
    time: formatRelativeTime(updatedAtMs),
  };
}

// normalizeFunListingFromDb의 역변환 — 관리자 수정화면에서 저장할 때 flat 아이템을
// listings 테이블 컬럼 + details jsonb로 다시 분리한다.
export const FUN_DB_COLUMN_KEYS = new Set([
  "id", "cat", "title", "titleEn", "desc", "price", "free", "loc", "address",
  "status", "reservedUntil", "emoji", "photos", "views", "likes", "bookmarkCount", "chats", "seller", "time",
  "eventStart", "eventEnd", "eventStartRaw", "eventEndRaw", "updatedAt", "createdAt",
]);

// 마스터 시트 자동동기화 스크립트(scripts/sync-fun-listings.mjs)가 참조하는 것과 같은 목록 —
// 관리자가 수정화면에서 이 필드들 중 하나라도 바꾸면 details.adminLockedFields에 기록되고,
// 자동동기화는 그 필드를 다시 덮어쓰지 않는다. 두 파일이 어긋나면 동기화 스크립트 쪽 주석에서도 이 파일을 참조하라고 되어 있다.
//
// 별점·리뷰수·리뷰링크(reviewSite/googleRatingRef/googleReviewCountRef/googleReviewUrl)는
// 일부러 뺐다 — 이 값들은 시간이 지나며 계속 바뀌는 게 정상(리뷰가 쌓임)이라, 관리자가 한 번
// 고쳤다고 영구히 멈추면 안 되고 자동화가 항상 최신값으로 갱신해야 한다(2026-09-17 사용자 요청).
export const FUN_ADMIN_LOCKABLE_KEYS = [
  "title", "titleEn", "desc", "funType", "attrCategory", "attrSubcategory", "organizer",
  "loc", "region", "address", "mrt", "accessNote", "website", "mapsSearchUrl",
  "operatingStatus", "eventStart", "eventEnd", "eventTimeNote",
  "price", "free", "hoursNote", "reservationNote", "indoor",
  "recommendedDuration", "recommendedTime", "priority",
  "strollerNote", "wheelchairNote", "rainNote", "kidsFriendly", "photoSpot",
  "travelerTip", "searchTagsArr", "lastConfirmed", "contentType",
];

export function toNumericPriceClient(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^[0-9]+(\.[0-9]+)?$/.test(trimmed)) return null;
  return Number(trimmed);
}

export function denormalizeFunListingForDb(flat) {
  const details = {};
  for (const [k, v] of Object.entries(flat)) {
    if (!FUN_DB_COLUMN_KEYS.has(k)) details[k] = v;
  }
  details.sellerNickname = flat.seller ?? "pija Chef";
  const priceNum = toNumericPriceClient(flat.price);
  if (priceNum === null) {
    if (flat.price) details.priceRaw = flat.price;
  } else {
    delete details.priceRaw;
  }
  return {
    row: {
      title: flat.title,
      title_en: flat.titleEn || null,
      description: flat.desc || null,
      price: priceNum,
      free: !!flat.free,
      loc: flat.loc || null,
      address: flat.address || null,
      status: flat.status || "active",
      emoji: flat.emoji || null,
      photos: flat.photos || [],
      views: flat.views ?? 0,
      likes: flat.likes ?? 0,
      event_start: flat.eventStart || null,
      event_end: flat.eventEnd || null,
    },
    details,
  };
}
