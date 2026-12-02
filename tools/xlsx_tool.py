#!/usr/bin/env python3
"""PIJA 자동화 워크북(.xlsx)을 '서식 그대로' 읽고 고치는 도구 — 표준 라이브러리만 씀.

왜 openpyxl/SheetJS를 안 쓰나: 그 라이브러리들은 저장할 때 styles·sharedStrings·시트 XML을 통째로 다시 만들어서
열 너비·행 높이·줄바꿈 서식·'숫자를 텍스트로 저장' 경고 끄기(ignoredErrors) 같은 원본 서식이 바뀌거나 사라진다.
이 도구는 바뀐 셀이 들어 있는 행만 다시 쓰고, 나머지 XML·zip 항목은 바이트 그대로 둔다.

사용법(모든 출력은 UTF-8 JSON):
  python3 tools/xlsx_tool.py readme   <wb>                       # 00_README 전체 텍스트
  python3 tools/xlsx_tool.py sheets   <wb>                       # 시트 이름·행 수·헤더
  python3 tools/xlsx_tool.py query    <wb> <sheet> [--where col=val]... [--contains col=txt]...
                                       [--empty col]... [--cols a,b,c] [--sort col] [--desc] [--limit N] [--offset N]
  python3 tools/xlsx_tool.py get      <wb> <sheet> --key entity_id --id SGB-0001
  python3 tools/xlsx_tool.py next-id  <wb> <sheet> --col entity_id --prefix SGB-
  python3 tools/xlsx_tool.py apply    <wb> --ops ops.json [--dry-run]
  python3 tools/xlsx_tool.py verify   <wb>                       # zip·XML이 깨지지 않았는지 점검
  python3 tools/xlsx_tool.py close-ended <wb> [--dry-run]        # 즐길거리: 종료일 지난 행 종료 처리(기존 관행 그대로)

apply의 ops.json = 연산 배열:
  {"op":"update","sheet":"02_업체검색마스터","key":"entity_id","id":"SGB-0001",
   "set":{"phone":"+65 ...","last_verified":"2026-11-30"},
   "log":{"change_type":"수정","reason":"Google 지도 재확인","source_url":"https://..."}}   # log가 있으면 바뀐 칸마다 03_변경이력 자동 기록
  {"op":"append","sheet":"02_업체검색마스터","row":{...}, "log":{...}}                      # entity_id 등 비우면 자동 번호 X — 직접 next-id로 채울 것
지키는 규칙(코드로 강제):
  - 마스터 시트의 admin_locked_fields에 적힌 열은 바꾸지 않음(google_rating_ref·google_review_count_ref·google_review_url만 예외).
  - admin_locked_fields 열 자체는 쓰지 않음.
  - 02_업체검색마스터: google_review_count_ref가 기존보다 클 때만 rating·count 둘 다 갱신(README 18번).
  - 02_업체검색마스터 신규 행: canonical_key가 08_삭제·재등록차단(reimport_block_yn=Y)이나 기존 행과 겹치면 거부.
  - 02_즐길거리마스터 신규 행: canonical_key가 기존 행과 겹치면 거부. 이름(한·영)+시작일이 같은 행이 있어도 거부(2026-12-02).
  - 02_업체검색마스터 신규 행: 이름이 같고 주소나 전화가 같은 행이 있으면 거부(2026-12-02).
  - 키 열(entity_id 등) 중복 추가 거부.
"""
import json, os, re, sys, zipfile, shutil, tempfile
from collections import OrderedDict
from html import unescape

sys.stdout.reconfigure(encoding="utf-8")
NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
ATTRS = r'((?:\s+[\w:]+="[^"]*")*)'
ROW_RE = re.compile(r"<row" + ATTRS + r"\s*(/>|>(.*?)</row>)", re.S)
CELL_RE = re.compile(r'<c' + ATTRS + r"\s*(/>|>(.*?)</c>)", re.S)
ATTR_RE = re.compile(r'([\w:]+)="([^"]*)"')
T_RE = re.compile(r"<t(?:\s[^>]*)?>(.*?)</t>|<t\s*/>", re.S)
V_RE = re.compile(r"<v>(.*?)</v>", re.S)
INVALID_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f]")
NUM_RE = re.compile(r"^-?\d+(\.\d+)?$")

ALWAYS_REFRESH = {"google_rating_ref", "google_review_count_ref", "google_review_url"}
MASTER_SHEETS = {"02_업체검색마스터", "02_즐길거리마스터"}
HISTORY_SHEET = "03_변경이력"
BIZ_MASTER = "02_업체검색마스터"
BIZ_BLOCK = "08_삭제·재등록차단"
NO_LOG_FIELDS = {"last_verified"}
# 앱 DB → 엑셀 역동기화(sync/scripts/reverse-sync-*.mjs)만 켠다 — 관리자가 앱에서 고친 값·잠금 목록을 엑셀에 옮겨야 해서
# 잠금 보호·리뷰수 감소 차단을 건너뛴다. 워크플로가 환경변수로만 켜고, Claude 단계의 Bash 허용 규칙으로는 켤 수 없다.
TRUSTED = os.environ.get("PIJA_TRUSTED_SYNC") == "1"


def normkey(s):
    import unicodedata
    return unicodedata.normalize("NFKC", str(s or "")).strip().casefold()


def normtitle(s):
    """이름 비교용 — 공백·기호를 빼고 소문자로(예: '싱가포르 코믹콘 2026' == '싱가포르코믹콘2026')"""
    import re
    return re.sub(r"[^0-9a-z가-힣]", "", normkey(s))


def find_similar(sh, row):
    """canonical_key 형식이 달라 못 잡는 중복(2026-12-02 코믹콘 2026 이중 등록)을 잡는다.
    즐길거리: 이름(한글 또는 영어)이 같고 시작일이 같으면 같은 행사. 업체: 이름이 같고 주소나 전화가 같으면 같은 업체."""
    import re
    names = {normtitle(row.get(k)) for k in ("title_ko", "title_en")} - {""}
    if not names:
        return None
    is_fun = "start_date" in sh.headers
    digits = lambda v: re.sub(r"\D", "", str(v or ""))[-8:]
    for d in sh.data_rows():
        if not ({normtitle(d.get(k)) for k in ("title_ko", "title_en")} & names):
            continue
        if is_fun:
            if str(d.get("start_date") or "")[:10] == str(row.get("start_date") or "")[:10]:
                return d
        else:
            same_addr = normtitle(d.get("address")) and normtitle(d.get("address")) == normtitle(row.get("address"))
            same_phone = digits(d.get("phone")) and digits(d.get("phone")) == digits(row.get("phone"))
            if same_addr or same_phone or not (row.get("address") or row.get("phone")):
                return d
    return None


def col_to_idx(c):
    n = 0
    for ch in c:
        n = n * 26 + (ord(ch) - 64)
    return n


def idx_to_col(n):
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def parse_attrs(s):
    return OrderedDict(ATTR_RE.findall(s or ""))


def attrs_str(d):
    return "".join(f' {k}="{v}"' for k, v in d.items())


def text_of_si(inner):
    inner = re.sub(r"<rPh\b.*?</rPh>", "", inner, flags=re.S)
    return "".join(unescape(m.group(1) or "") for m in T_RE.finditer(inner))


class Cell:
    __slots__ = ("col", "attrs", "inner", "raw", "dirty")

    def __init__(self, col, attrs, inner, raw):
        self.col, self.attrs, self.inner, self.raw, self.dirty = col, attrs, inner, raw, False


class Row:
    __slots__ = ("r", "attrs", "cells", "raw", "dirty")

    def __init__(self, r, attrs, cells, raw):
        self.r, self.attrs, self.cells, self.raw, self.dirty = r, attrs, cells, raw, False


class Sheet:
    def __init__(self, wb, name, path, xml):
        self.wb, self.name, self.path, self.xml = wb, name, path, xml
        m = re.search(r"<sheetData\s*/>|<sheetData>(.*)</sheetData>", xml, re.S)
        if not m:
            raise ValueError(f"sheetData 없음: {name}")
        self.sd_span = m.span()
        body = m.group(1) or ""
        self.rows = OrderedDict()
        for rm in ROW_RE.finditer(body):
            attrs = parse_attrs(rm.group(1))
            r = int(attrs["r"])
            cells = OrderedDict()
            for cm in CELL_RE.finditer(rm.group(3) or ""):
                ca = parse_attrs(cm.group(1))
                col = re.match(r"[A-Z]+", ca["r"]).group(0)
                cells[col] = Cell(col, ca, cm.group(3), cm.group(0))
            self.rows[r] = Row(r, attrs, cells, rm.group(0))
        self.dirty = False
        hdr = self.rows.get(1)
        self.headers = OrderedDict()  # name -> col letter
        if hdr:
            for col, c in hdr.cells.items():
                v = self.value(c)
                if v not in (None, "") and v not in self.headers:
                    self.headers[v] = col

    # ---- 읽기
    def value(self, c):
        if c is None:
            return None
        t = c.attrs.get("t")
        inner = c.inner or ""
        if t == "inlineStr":
            return text_of_si(inner)
        vm = V_RE.search(inner)
        if not vm:
            return None
        v = unescape(vm.group(1))
        if t == "s":
            return self.wb.sst[int(v)]
        if t == "b":
            return "TRUE" if v == "1" else "FALSE"
        return v

    def is_numeric_cell(self, c):
        return c is not None and c.attrs.get("t") in (None, "n") and V_RE.search(c.inner or "") is not None

    def data_rows(self):
        out = []
        for r, row in self.rows.items():
            if r == 1:
                continue
            d = OrderedDict(_row=r)
            empty = True
            for name, col in self.headers.items():
                v = self.value(row.cells.get(col))
                d[name] = v
                if v not in (None, ""):
                    empty = False
            if not empty:
                out.append(d)
        return out

    # ---- 쓰기
    def _template_cell(self, col, before_r):
        for r in reversed([k for k in self.rows if 1 < k < before_r]):
            c = self.rows[r].cells.get(col)
            if c is not None:
                return c
        return None

    def set_value(self, r, col, value):
        row = self.rows.get(r)
        if row is None:
            raise KeyError(r)
        old = row.cells.get(col)
        tmpl = old or self._template_cell(col, r)
        style = tmpl.attrs.get("s") if tmpl is not None else None
        ref = f"{col}{r}"
        if value is None or value == "":
            if old is None:
                return
            na = OrderedDict([("r", ref)] + ([("s", old.attrs["s"])] if "s" in old.attrs else []))
            new = Cell(col, na, None, None)
        else:
            s = INVALID_XML.sub("", str(value))
            na = OrderedDict([("r", ref)])
            if style is not None:
                na["s"] = style
            if NUM_RE.match(s) and self.is_numeric_cell(tmpl):
                new = Cell(col, na, f"<v>{s}</v>", None)
            elif isinstance(value, bool) and tmpl is not None and tmpl.attrs.get("t") == "b":
                na["t"] = "b"
                new = Cell(col, na, f"<v>{1 if value else 0}</v>", None)
            else:
                na["t"] = "s"
                new = Cell(col, na, f"<v>{self.wb.sst_index(s)}</v>", None)
        new.dirty = True
        row.cells[col] = new
        row.cells = OrderedDict(sorted(row.cells.items(), key=lambda kv: col_to_idx(kv[0])))
        row.dirty = self.dirty = True

    def append_row(self):
        last = max(self.rows) if self.rows else 0
        r = last + 1
        tmpl = self.rows.get(last) if last > 1 else None
        attrs = OrderedDict([("r", str(r))])
        if tmpl is not None:
            for k, v in tmpl.attrs.items():
                if k not in ("r", "ht", "customHeight"):
                    attrs[k] = v
        row = Row(r, attrs, OrderedDict(), None)
        row.dirty = self.dirty = True
        self.rows[r] = row
        return r

    def serialize(self):
        parts = []
        for r, row in self.rows.items():
            if not row.dirty:
                parts.append(row.raw)
                continue
            cells = []
            for c in row.cells.values():
                if not c.dirty and c.raw is not None:
                    cells.append(c.raw)
                elif c.inner is None:
                    cells.append(f"<c{attrs_str(c.attrs)}/>")
                else:
                    cells.append(f"<c{attrs_str(c.attrs)}>{c.inner}</c>")
            if cells:
                cols = [col_to_idx(c.col) for c in row.cells.values()]
                if "spans" in row.attrs:
                    lo, hi = (int(x) for x in row.attrs["spans"].split(":"))
                    row.attrs["spans"] = f"{min(lo, min(cols))}:{max(hi, max(cols))}"
                parts.append(f"<row{attrs_str(row.attrs)}>{''.join(cells)}</row>")
            else:
                parts.append(f"<row{attrs_str(row.attrs)}/>")
        body = "".join(parts)
        xml = self.xml[: self.sd_span[0]] + f"<sheetData>{body}</sheetData>" + self.xml[self.sd_span[1]:]
        # dimension·ignoredErrors 범위를 새 마지막 행까지 넓힘(원래 있던 것만)
        last = max(self.rows) if self.rows else 1
        maxcol = max((col_to_idx(c) for row in self.rows.values() for c in row.cells), default=1)

        def widen(m):
            a, b = m.group(1), m.group(2)
            bm = re.match(r"([A-Z]+)(\d+)", b)
            if not bm:
                return m.group(0)
            col = idx_to_col(max(col_to_idx(bm.group(1)), maxcol))
            return f'{m.group(0).split("=")[0]}="{a}:{col}{max(int(bm.group(2)), last)}"'

        xml = re.sub(r'<dimension ref="([A-Z]+\d+):([A-Z]+\d+)"', lambda m: "<dimension ref=" + widen(m).split("=", 1)[1], xml, count=1)
        xml = re.sub(r'(?<=<ignoredError )sqref="([A-Z]+\d+):([A-Z]+\d+)"', lambda m: "sqref=" + widen(m).split("=", 1)[1], xml)
        return xml


class Workbook:
    def __init__(self, path):
        self.path = path
        with zipfile.ZipFile(path) as z:
            self.infos = z.infolist()
            self.data = {i.filename: z.read(i.filename) for i in self.infos}
        wbxml = self.data["xl/workbook.xml"].decode("utf-8")
        rels = self.data["xl/_rels/workbook.xml.rels"].decode("utf-8")
        relmap = {}
        for m in re.finditer(r"<Relationship\b([^>]*)/?>", rels):
            a = parse_attrs(m.group(1))
            relmap[a.get("Id")] = a.get("Target")
        self.sheet_paths = OrderedDict()
        for m in re.finditer(r"<sheet\b([^>]*)/>", wbxml):
            a = parse_attrs(m.group(1))
            tgt = relmap[a["r:id"]]
            tgt = tgt.lstrip("/")
            if not tgt.startswith("xl/"):
                tgt = "xl/" + tgt
            self.sheet_paths[unescape(a["name"])] = tgt
        self.sst_path = "xl/sharedStrings.xml"
        sx = self.data[self.sst_path].decode("utf-8")
        self.sst_xml = sx
        self.sst = [text_of_si(m.group(1)) for m in re.finditer(r"<si>(.*?)</si>", sx, re.S)]
        self.sst_lookup = {}
        for i, s in enumerate(self.sst):
            self.sst_lookup.setdefault(s, i)
        self.sst_new = []
        self.sst_added_refs = 0
        self._sheets = {}

    def sheet(self, name):
        if name not in self.sheet_paths:
            raise SystemExit(f"시트 없음: {name} (있는 시트: {', '.join(self.sheet_paths)})")
        if name not in self._sheets:
            p = self.sheet_paths[name]
            self._sheets[name] = Sheet(self, name, p, self.data[p].decode("utf-8"))
        return self._sheets[name]

    def sst_index(self, s):
        self.sst_added_refs += 1
        if s in self.sst_lookup:
            return self.sst_lookup[s]
        i = len(self.sst)
        self.sst.append(s)
        self.sst_lookup[s] = i
        self.sst_new.append(s)
        return i

    def save(self):
        out = dict(self.data)
        for sh in self._sheets.values():
            if sh.dirty:
                out[sh.path] = sh.serialize().encode("utf-8")
        if self.sst_new or self.sst_added_refs:
            sx = self.sst_xml
            parts = []
            for s in self.sst_new:
                keep = ' xml:space="preserve"' if (s != s.strip() or "\n" in s) else ""
                parts.append("<si><t" + keep + ">" + esc(s) + "</t></si>")
            if parts:
                sx = sx.replace("</sst>", "".join(parts) + "</sst>")
            head_end = sx.index(">", sx.index("<sst")) + 1
            head = sx[:head_end]
            head = re.sub(r'\bcount="(\d+)"', lambda k: f'count="{int(k.group(1)) + self.sst_added_refs}"', head, count=1)
            head = re.sub(r'\buniqueCount="(\d+)"', lambda k: f'uniqueCount="{int(k.group(1)) + len(self.sst_new)}"', head, count=1)
            sx = head + sx[head_end:]
            out[self.sst_path] = sx.encode("utf-8")
        fd, tmp = tempfile.mkstemp(suffix=".xlsx", dir=os.path.dirname(os.path.abspath(self.path)))
        os.close(fd)
        with zipfile.ZipFile(tmp, "w") as z:
            for info in self.infos:
                zi = zipfile.ZipInfo(info.filename, date_time=info.date_time)
                zi.compress_type = info.compress_type
                zi.external_attr = info.external_attr
                z.writestr(zi, out[info.filename])
        Workbook(tmp)  # 다시 열어서 깨지지 않았는지 확인
        shutil.move(tmp, self.path)


# ---------------- 명령
def emit(obj):
    print(json.dumps(obj, ensure_ascii=False, indent=1, default=str))


def cmd_readme(wb, args):
    name = next((n for n in wb.sheet_paths if "README" in n.upper()), None)
    sh = wb.sheet(name)
    for r, row in sh.rows.items():
        vals = [sh.value(c) for c in row.cells.values()]
        vals = [v for v in vals if v not in (None, "")]
        if vals:
            print(" | ".join(vals))


def cmd_sheets(wb, args):
    out = []
    for n in wb.sheet_paths:
        sh = wb.sheet(n)
        out.append({"sheet": n, "rows": max(0, len(sh.rows) - 1), "headers": list(sh.headers)})
    emit(out)


def opt(args, name, multi=False, default=None):
    vals, i = [], 0
    while i < len(args):
        if args[i] == name and i + 1 < len(args):
            vals.append(args[i + 1]); i += 2
        else:
            i += 1
    return vals if multi else (vals[0] if vals else default)


def cmd_query(wb, args):
    sh = wb.sheet(args[0])
    rows = sh.data_rows()
    for w in opt(args, "--where", True):
        k, v = w.split("=", 1)
        rows = [r for r in rows if str(r.get(k) or "") == v]
    for w in opt(args, "--contains", True):
        k, v = w.split("=", 1)
        rows = [r for r in rows if v.lower() in str(r.get(k) or "").lower()]
    for k in opt(args, "--empty", True):
        rows = [r for r in rows if r.get(k) in (None, "")]
    s = opt(args, "--sort")
    if s:
        rows.sort(key=lambda r: str(r.get(s) or ""), reverse="--desc" in args)
    total = len(rows)
    off = int(opt(args, "--offset", default="0"))
    lim = int(opt(args, "--limit", default="50"))
    rows = rows[off: off + lim]
    cols = opt(args, "--cols")
    if cols:
        keep = ["_row"] + cols.split(",")
        rows = [OrderedDict((k, r.get(k)) for k in keep) for r in rows]
    emit({"total": total, "rows": rows})


def find_row(sh, key, id_):
    col = sh.headers.get(key)
    if not col:
        raise SystemExit(f"{sh.name}에 '{key}' 열 없음")
    for r, row in sh.rows.items():
        if r > 1 and sh.value(row.cells.get(col)) == id_:
            return r
    return None


def row_dict(sh, r):
    row = sh.rows[r]
    return OrderedDict((n, sh.value(row.cells.get(c))) for n, c in sh.headers.items())


def cmd_get(wb, args):
    sh = wb.sheet(args[0])
    r = find_row(sh, opt(args, "--key"), opt(args, "--id"))
    emit(row_dict(sh, r) if r else None)


def next_id(sh, col, prefix):
    c = sh.headers[col]
    best, width = 0, None
    for r, row in sh.rows.items():
        v = sh.value(row.cells.get(c)) if r > 1 else None
        if v and v.startswith(prefix):
            m = re.match(r"(\d+)$", v[len(prefix):])
            if m:
                best = max(best, int(m.group(1))); width = width or len(m.group(1))
    return f"{prefix}{str(best + 1).zfill(width or 4)}"


def cmd_next_id(wb, args):
    emit(next_id(wb.sheet(args[0]), opt(args, "--col"), opt(args, "--prefix")))


def history_prefix(sh):
    c = sh.headers["history_id"]
    last = None
    for r in reversed(list(sh.rows)):
        if r > 1:
            last = sh.value(sh.rows[r].cells.get(c))
            if last:
                break
    m = re.match(r"(.*?)(\d+)$", last or "H00000")
    return m.group(1)


def today():
    import datetime as dt
    return (dt.datetime.utcnow() + dt.timedelta(hours=8)).strftime("%Y-%m-%d")  # 싱가포르 날짜


def cmd_apply(wb, args):
    ops = json.load(open(opt(args, "--ops"), encoding="utf-8"))
    dry = "--dry-run" in args
    report = {"updated_cells": 0, "appended_rows": 0, "history_rows": 0, "skipped": [], "errors": []}
    hist = wb.sheet(HISTORY_SHEET) if HISTORY_SHEET in wb.sheet_paths else None
    hprefix = history_prefix(hist) if hist else None

    def log_change(entity_id, title, field, old, new, log):
        if not hist or not log:
            return
        r = hist.append_row()
        vals = {"history_id": next_id(hist, "history_id", hprefix), "changed_at": log.get("changed_at") or today(),
                "entity_id": entity_id, "change_type": log.get("change_type", "UPDATE"), "title": title,
                "field_name": field, "old_value": old, "new_value": new, "reason": log.get("reason"),
                "source_url": log.get("source_url")}
        for k, v in vals.items():
            if k in hist.headers and v not in (None, ""):
                hist.set_value(r, hist.headers[k], v)
        report["history_rows"] += 1

    for i, op in enumerate(ops):
        try:
            sh = wb.sheet(op["sheet"])
            if op["op"] == "update":
                r = find_row(sh, op["key"], op["id"])
                if not r:
                    report["errors"].append(f"#{i} {op['id']} 행 없음"); continue
                cur = row_dict(sh, r)
                sets = dict(op["set"])
                locked = {x.strip() for x in str(cur.get("admin_locked_fields") or "").split(",") if x.strip()}
                if sh.name in MASTER_SHEETS and not TRUSTED:
                    sets.pop("admin_locked_fields", None)
                    for f in list(sets):
                        if f in locked and f not in ALWAYS_REFRESH:
                            report["skipped"].append(f"{op['id']}.{f}: admin_locked_fields 보호"); sets.pop(f)
                if not TRUSTED and sh.name == BIZ_MASTER and ("google_review_count_ref" in sets or "google_rating_ref" in sets):
                    def num(x):
                        try: return float(str(x).replace(",", ""))
                        except Exception: return None
                    new_c, old_c = num(sets.get("google_review_count_ref")), num(cur.get("google_review_count_ref"))
                    if new_c is None or (old_c is not None and new_c <= old_c):
                        sets.pop("google_review_count_ref", None); sets.pop("google_rating_ref", None)
                        report["skipped"].append(f"{op['id']}: 리뷰수가 기존({old_c})보다 크지 않아 평점·리뷰수 유지(README 18번)")
                title = cur.get("title_ko") or cur.get("title") or ""
                for f, v in sets.items():
                    if f not in sh.headers:
                        report["errors"].append(f"#{i} {sh.name}에 '{f}' 열 없음"); continue
                    old = cur.get(f)
                    nv = None if v is None else str(v)
                    if (old or "") == (nv or ""):
                        continue
                    sh.set_value(r, sh.headers[f], v)
                    report["updated_cells"] += 1
                    if f not in NO_LOG_FIELDS:
                        lg = op.get("log") or (None if TRUSTED or sh.name not in MASTER_SHEETS else {"change_type": "UPDATE", "reason": "자동화 갱신(사유 미기재)"})
                        log_change(op["id"], title, f, old, nv, lg)
            elif op["op"] == "append":
                row = dict(op["row"])
                key = op.get("key") or next(iter(sh.headers))
                if not row.get(key):
                    report["errors"].append(f"#{i} {key} 값이 비어 있음"); continue
                # 중복 거부는 ID 열에만 — 04_실행요약(run_date)·05_검증결과(구분)처럼 같은 값이 여러 행인 게 정상인 시트는 통과
                id_like = key.endswith("_id") or key in ("block_key", "canonical_key")
                if id_like and find_row(sh, key, row[key]):
                    report["errors"].append(f"#{i} {row[key]} 이미 있음 — update를 쓸 것"); continue
                if sh.name in MASTER_SHEETS:
                    if not TRUSTED:
                        row.pop("admin_locked_fields", None)
                    ck = normkey(row.get("canonical_key"))
                    if ck and any(normkey(d.get("canonical_key")) == ck for d in sh.data_rows()):
                        report["errors"].append(f"#{i} canonical_key 중복: {ck}"); continue
                    if not TRUSTED:
                        dup = find_similar(sh, row)
                        if dup:
                            report["errors"].append(f"#{i} 이미 있는 레코드와 같음(이름·날짜/주소 일치): {dup.get('entity_id')} {dup.get('title_ko')} — 신규 대신 그 행을 update할 것"); continue
                    if sh.name == BIZ_MASTER and ck and BIZ_BLOCK in wb.sheet_paths:
                        b = wb.sheet(BIZ_BLOCK)
                        hit = [d for d in b.data_rows() if ck in (normkey(d.get("block_key")), normkey(d.get("canonical_key"))) and normkey(d.get("reimport_block_yn") or "Y") != "n"]
                        if hit:
                            report["errors"].append(f"#{i} 재등록 차단 업체: {ck}"); continue
                r = sh.append_row()
                for f, v in row.items():
                    if f in sh.headers and v not in (None, ""):
                        sh.set_value(r, sh.headers[f], v)
                    elif f not in sh.headers:
                        report["errors"].append(f"#{i} {sh.name}에 '{f}' 열 없음(무시)")
                report["appended_rows"] += 1
                if op.get("log") and sh.name != HISTORY_SHEET:
                    log_change(row[key], row.get("title_ko") or "", "record", "", json.dumps(row, ensure_ascii=False), op["log"])
            else:
                report["errors"].append(f"#{i} 알 수 없는 op: {op.get('op')}")
        except SystemExit as e:
            report["errors"].append(f"#{i} {e}")
        except Exception as e:  # 한 연산 실패가 전체를 막지 않게
            report["errors"].append(f"#{i} {type(e).__name__}: {e}")
    if not dry:
        wb.save()
    report["saved"] = not dry
    emit(report)


def cmd_close_ended(wb, args):
    """즐길거리: 종료일(없으면 시작일)이 오늘(싱가포르)보다 과거인 EVENT의 예정·진행중을 종료로, 시작한 예정은 진행중으로.
    기존 워크북이 쓰던 값 그대로(종료 → 보관/비노출, 사유 '종료일 경과에 따른 자동 종료')."""
    sh = wb.sheet("02_즐길거리마스터")
    t = opt(args, "--today") or today()
    ops = []
    for d in sh.data_rows():
        if d.get("record_kind") == "ATTRACTION":
            continue
        st, en = str(d.get("start_date") or "")[:10], str(d.get("end_date") or "")[:10]
        last = en or st
        status = d.get("lifecycle_status")
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", last or ""):
            continue
        if last < t and status in ("예정", "진행중"):
            ops.append({"op": "update", "sheet": sh.name, "key": "entity_id", "id": d["entity_id"],
                        "set": {"lifecycle_status": "종료", "publish_status": "보관", "release_gate": "비노출"},
                        "log": {"change_type": "UPDATE", "reason": "종료일 경과에 따른 자동 종료"}})
        elif status == "예정" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", st) and st <= t <= (en or st):
            ops.append({"op": "update", "sheet": sh.name, "key": "entity_id", "id": d["entity_id"],
                        "set": {"lifecycle_status": "진행중"},
                        "log": {"change_type": "UPDATE", "reason": "시작일 도래에 따른 자동 진행중 전환"}})
    path = opt(args, "--out") or "close-ended-ops.json"
    json.dump(ops, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    cmd_apply(wb, ["--ops", path] + (["--dry-run"] if "--dry-run" in args else []))


def cmd_verify(wb, args):
    import xml.dom.minidom
    bad = []
    for n, p in wb.sheet_paths.items():
        try:
            xml.dom.minidom.parseString(wb.data[p])
        except Exception as e:
            bad.append(f"{n}: {e}")
    try:
        xml.dom.minidom.parseString(wb.data[wb.sst_path])
    except Exception as e:
        bad.append(f"sharedStrings: {e}")
    emit({"ok": not bad, "problems": bad, "sheets": len(wb.sheet_paths), "shared_strings": len(wb.sst)})


def main():
    if len(sys.argv) < 3:
        print(__doc__); sys.exit(1)
    cmd, path, rest = sys.argv[1], sys.argv[2], sys.argv[3:]
    wb = Workbook(path)
    {"readme": cmd_readme, "sheets": cmd_sheets, "query": cmd_query, "get": cmd_get,
     "next-id": cmd_next_id, "apply": cmd_apply, "verify": cmd_verify, "close-ended": cmd_close_ended}[cmd](wb, rest)


if __name__ == "__main__":
    main()
