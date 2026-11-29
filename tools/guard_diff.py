#!/usr/bin/env python3
"""업로드 전 안전 검사: 원본(before)과 갱신본(after)을 비교해 '포맷 유지·삭제 금지' 규칙을 어기면 실패(exit 1).

검사 내용
  - zip 항목 목록·순서 동일, 시트 이외 파일(styles·theme·workbook·rels 등)은 바이트 동일
  - 00_README 시트 바이트 동일(규칙 문서는 자동화가 고치지 않음)
  - 모든 시트의 1행(헤더) 동일
  - 행 수가 줄지 않음, 기존 행의 키(첫 열 값)가 사라지지 않음(물리 삭제 금지 — README 13번)
  - 시트 XML의 sheetData 밖 부분(열 너비·틀·여백 등)은 dimension/ignoredErrors 범위만 빼고 동일
출력: 시트별 바뀐 셀 수·추가 행 수 요약(JSON)
"""
import json, re, sys, zipfile
sys.path.insert(0, __file__.rsplit("/", 1)[0] if "/" in __file__ else ".")
from xlsx_tool import Workbook  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")


def outside_sheetdata(xml):
    xml = re.sub(r"<sheetData\s*/>|<sheetData>.*</sheetData>", "<sheetData/>", xml, flags=re.S)
    xml = re.sub(r'<dimension ref="[^"]*"', '<dimension ref=""', xml)
    return re.sub(r'(<ignoredError )sqref="[^"]*"', r'\1sqref=""', xml)


def main(before, after):
    problems, summary = [], {}
    za, zb = zipfile.ZipFile(before), zipfile.ZipFile(after)
    if [i.filename for i in za.infolist()] != [i.filename for i in zb.infolist()]:
        problems.append("zip 항목 목록이 달라짐")
    a, b = Workbook(before), Workbook(after)
    sheet_files = set(a.sheet_paths.values())
    for name in za.namelist():
        if name in sheet_files or name == a.sst_path:
            continue
        if name in zb.namelist() and za.read(name) != zb.read(name):
            problems.append(f"서식/구조 파일이 바뀜: {name}")
    if list(a.sheet_paths) != list(b.sheet_paths):
        problems.append("시트 이름·순서가 달라짐")
    for name, path in a.sheet_paths.items():
        if name not in b.sheet_paths:
            continue
        ra, rb = za.read(path), zb.read(b.sheet_paths[name])
        if "README" in name.upper():
            if ra != rb:
                problems.append(f"{name}이 바뀜(README는 수정 금지)")
            continue
        if outside_sheetdata(ra.decode("utf-8")) != outside_sheetdata(rb.decode("utf-8")):
            problems.append(f"{name}: 시트 설정(열 너비·보기 등)이 바뀜")
        sa, sb = a.sheet(name), b.sheet(name)
        if list(sa.headers.items()) != list(sb.headers.items()):
            problems.append(f"{name}: 헤더가 바뀜")
        da, db = sa.data_rows(), sb.data_rows()
        if len(db) < len(da):
            problems.append(f"{name}: 행 수 감소 {len(da)} → {len(db)}")
        first = next(iter(sa.headers), None)
        if first:
            ka = [r.get(first) for r in da if r.get(first)]
            kb = {r.get(first) for r in db}
            missing = [k for k in ka if k not in kb]
            if missing:
                problems.append(f"{name}: 기존 행 {len(missing)}개가 사라짐(예: {missing[:3]})")
        changed = 0
        bmap = {r["_row"]: r for r in db}
        for r in da:
            rb_ = bmap.get(r["_row"])
            if rb_:
                changed += sum(1 for k in sa.headers if (r.get(k) or "") != (rb_.get(k) or ""))
        if changed or len(db) != len(da):
            summary[name] = {"changed_cells": changed, "added_rows": len(db) - len(da)}
    print(json.dumps({"ok": not problems, "problems": problems, "changes": summary}, ensure_ascii=False, indent=1))
    sys.exit(0 if not problems else 1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
