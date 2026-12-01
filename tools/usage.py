#!/usr/bin/env python3
"""Claude 구독 사용량(5시간 창·주간) 읽기 — claude -p --output-format stream-json 의 rate_limit_event에서.
  usage.py check <jsonl>   : 브레이크 기준(USAGE_STOP_5H/7D) 미만이면 exit 0, 넘으면 exit 1
  usage.py line <jsonl>    : 사람이 읽는 한 줄 요약
  usage.py alert <jsonl> <kind> <slot> : 알릴 일이 있으면 메시지 출력(없으면 빈 출력)
2026-12-02 사용자 요청: 하루 4번 예약 실행이 사용량 한도를 넘지 않게 조절하고, 넘을 것 같으면 알려줘."""
import json, os, sys
sys.stdout.reconfigure(encoding="utf-8")

def events(path):
    out = []
    try:
        for line in open(path, encoding="utf-8"):
            if '"rate_limit_event"' not in line:
                continue
            try:
                out.append(json.loads(line)["rate_limit_info"])
            except Exception:
                pass
    except FileNotFoundError:
        pass
    return out

def util(ev, win):
    try:
        return float(ev["unifiedWindows"][win]["utilization"])
    except Exception:
        return None

def summary(path):
    ev = events(path)
    rejected = any(e.get("status") == "rejected" for e in ev)
    # 초과 사용(usage credit)을 쓰기 시작한 신호 — 보이면 바로 멈춘다(2026-12-02 사용자 요청: 예약 작업은 credit 절대 사용 금지)
    overage = any(e.get("isUsingOverage") for e in ev)
    if not ev:
        return {"n": 0, "rejected": rejected, "overage": overage}
    first, last = ev[0], ev[-1]
    return {"n": len(ev), "rejected": rejected, "overage": overage,
            "h5_start": util(first, "five_hour"), "h5_end": util(last, "five_hour"),
            "d7_start": util(first, "seven_day"), "d7_end": util(last, "seven_day")}

pct = lambda v: "?" if v is None else f"{round(v * 100)}%"
cmd, path = sys.argv[1], sys.argv[2]
s = summary(path)
stop5 = float(os.environ.get("USAGE_STOP_5H", "0.90")); stop7 = float(os.environ.get("USAGE_STOP_7D", "0.95"))
if cmd == "check":
    over = s.get("rejected") or s.get("overage") or (s.get("h5_end") or 0) >= stop5 or (s.get("d7_end") or 0) >= stop7
    sys.exit(1 if over else 0)
if cmd == "line":
    if not s["n"]:
        print("사용량 정보 없음(Claude가 돌지 않았거나 기록 없음)")
    else:
        print(f"5시간 창 {pct(s['h5_start'])} → {pct(s['h5_end'])}, 주간 {pct(s['d7_start'])} → {pct(s['d7_end'])}"
              + (" · 한도 도달(rejected)" if s["rejected"] else "")
              + (f" · 브레이크(5시간 {round(stop5*100)}% / 주간 {round(stop7*100)}%)" if os.path.exists("work/usage-stop") else ""))
if cmd == "alert":
    kind, slot = sys.argv[3], sys.argv[4]
    label = {"thingstodo": "즐길거리", "localbiz": "업체검색"}.get(kind, kind)
    why = []
    if s.get("overage"): why.append("초과 사용(usage credit) 신호가 보여 즉시 멈췄어요")
    if s.get("rejected"): why.append("구독 사용량 한도에 도달해 작업이 중간에 멈췄어요(예비 실행이 이어서 해요)")
    if os.path.exists("work/usage-stop") and not s.get("rejected"): why.append("한도에 가까워 작업을 일찍 멈췄어요(사람이 쓸 몫을 남김)")
    if (s.get("d7_end") or 0) >= 0.70: why.append(f"주간 사용률이 {pct(s.get('d7_end'))}예요 — 이번 주 남은 실행·수동 사용을 줄이는 게 좋아요")
    if why:
        print(f"[{label} · 싱가포르 {slot}시 차례] " + " / ".join(why) + f"\n사용량: 5시간 창 {pct(s.get('h5_start'))} → {pct(s.get('h5_end'))}, 주간 {pct(s.get('d7_start'))} → {pct(s.get('d7_end'))}")
