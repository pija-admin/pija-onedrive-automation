#!/usr/bin/env bash
# 시작 전 사용량 확인(2026-12-02 사용자 요청: 예약 작업은 usage credit을 절대 쓰지 않게).
# 가장 싼 모델(Haiku)로 아주 짧은 요청 하나를 보내 현재 사용량(rate_limit_event)을 받아 보고,
# 세션 USAGE_STOP_5H·주간 USAGE_STOP_7D 이상이거나 초과 사용(credit) 중이거나 한도 도달이면 exit 1 — 본 작업을 시작하지 않는다.
# 결과 이벤트는 work/claude.jsonl에 덧붙여 요약·알림에도 쓰인다.
set -uo pipefail
out=work/preflight.jsonl
timeout 2m claude -p "Reply with the single word OK." --model claude-haiku-5-5 --max-turns 1 \
  --output-format stream-json --verbose > "$out" 2>/dev/null
cat "$out" >> work/claude.jsonl
if python3 tools/usage.py check "$out"; then
  echo "시작 전 사용량 확인: $(python3 tools/usage.py line "$out") — 진행"
  exit 0
fi
echo "::warning::시작 전 사용량 확인: $(python3 tools/usage.py line "$out") — 기준 이상이라 이번 Claude 작업은 시작하지 않음"
touch work/usage-stop
exit 1
