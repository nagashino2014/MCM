# -*- coding: utf-8 -*-
"""과거 공문 한글 원본(hwp·hwpx)의 본문을 MCM 공문 편집기(MailEditor) HTML 로 바꾼다. 원본은 읽기만 한다.

제목 줄 다음부터 붙임·서명 줄 앞까지를 본문으로 보고 문단·굵게·기울임·밑줄·정렬·들여쓰기·표(병합 포함)를 옮긴다.
결과는 frontend/lib/letter/html-parse.ts 가 읽는 서식만 쓴다. 적재는 import_letter_bodies.py.
"""
import re
import struct
import zipfile
import zlib
from html import escape
from pathlib import Path

import olefile
from lxml import etree

CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"
GANADA = "가나다라마바사아자차카타파하"


def fmt_no(kind, n):
    if kind == 1: return CIRCLED[n - 1] if n <= 20 else str(n)
    if kind in (8, 9): return GANADA[(n - 1) % 14]
    if kind == 2: return ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"][min(n, 10)]
    if kind == 3: return ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"][min(n, 10)]
    if kind == 4: return chr(64 + n)
    if kind == 5: return chr(96 + n)
    return str(n)


HWPX_KIND = {"DIGIT": 0, "CIRCLED_DIGIT": 1, "ROMAN_CAPITAL": 2, "ROMAN_SMALL": 3, "LATIN_CAPITAL": 4, "LATIN_SMALL": 5, "HANGUL_SYLLABLE": 8}


class Numbering:
    """자동 번호·글머리표는 글자가 아니라 문단 모양에 있으므로 직접 만들어 붙인다."""
    def __init__(self): self.count = {}
    def mark(self, nid, level, levels):
        c = self.count.setdefault(nid, [0] * 10)
        c[level] += 1
        for i in range(level + 1, 10): c[i] = 0
        if level >= len(levels): return ""
        form = levels[level][0]
        return re.sub(r"\^(\d)", lambda m: fmt_no(levels[int(m.group(1)) - 1][1], max(1, c[int(m.group(1)) - 1])) if int(m.group(1)) <= len(levels) else "", form)


# ── hwp ──
def records(b):
    p = 0
    while p + 4 <= len(b):
        h, = struct.unpack_from("<I", b, p); p += 4
        size = h >> 20
        if size == 0xFFF:
            size, = struct.unpack_from("<I", b, p); p += 4
        yield h & 0x3FF, (h >> 10) & 0x3FF, b[p:p + size]
        p += size


def read_hwp(path):
    ole = olefile.OleFileIO(str(path))
    try:
        comp = ole.openstream("FileHeader").read()[36] & 1
        rd = lambda n: zlib.decompress(ole.openstream(n).read(), -15) if comp else ole.openstream(n).read()
        chars, paras, nums, bullets = [], [], [], []
        for tag, _, d in records(rd("DocInfo")):
            if tag == 21:
                size, attr = struct.unpack_from("<iI", d, 42)
                chars.append((bool(attr & 2), bool(attr & 1), (attr >> 2) & 3 == 1))
            elif tag == 25:
                a, left, _r, indent = struct.unpack_from("<Iiii", d, 0)
                hid, = struct.unpack_from("<H", d, 30)
                paras.append({"align": {1: "left", 2: "right", 3: "center"}.get((a >> 2) & 7), "left": left / 200, "head": (a >> 23) & 3, "level": (a >> 25) & 7, "hid": hid})
            elif tag == 23:
                p, lv = 0, []
                try:
                    for _i in range(7):
                        attr, = struct.unpack_from("<I", d, p); n, = struct.unpack_from("<H", d, p + 12)
                        lv.append((d[p + 14:p + 14 + 2 * n].decode("utf-16le", "replace"), (attr >> 5) & 15)); p += 14 + 2 * n
                except struct.error: pass
                nums.append(lv)
            elif tag == 24:
                bullets.append(d[12:14].decode("utf-16le", "replace"))
        secs = sorted((e for e in ole.listdir() if e[0] == "BodyText"), key=lambda e: int(re.sub(r"\D", "", e[1]) or 0))
        root = {"lv": -1, "tag": None, "d": b"", "kids": []}
        for s in secs:
            stack = [root]
            for tag, lv, d in records(rd("/".join(s))):
                while stack[-1]["lv"] >= lv: stack.pop()
                node = {"lv": lv, "tag": tag, "d": d, "kids": []}
                stack[-1]["kids"].append(node); stack.append(node)
        numb = Numbering()

        def para(node):
            shape = paras[struct.unpack_from("<H", node["d"], 8)[0]]
            text = next((k["d"] for k in node["kids"] if k["tag"] == 67), b"")
            cs = next((k["d"] for k in node["kids"] if k["tag"] == 68), b"")
            pts = [struct.unpack_from("<II", cs, i) for i in range(0, len(cs) - 7, 8)]
            out, i, w, cur = [], 0, struct.unpack("<%dH" % (len(text) // 2), text), None
            buf = []
            while i < len(w):
                sid = next((s for p, s in reversed(pts) if p <= i), 0)
                f = chars[sid] if sid < len(chars) else (False,) * 3
                c = w[i]
                if c == 10: ch, step = "\n", 1
                elif c in (13, 0): ch, step = "", 1
                elif c == 9: ch, step = "    ", 8
                elif c == 24: ch, step = "-", 1
                elif c in (30, 31): ch, step = " ", 1
                elif 24 <= c < 32: ch, step = "", 1
                elif c < 32: ch, step = "", 8
                else: ch, step = None, 1
                if ch is None: buf.append((c, f))
                elif ch:
                    buf.extend((ord(x), f) for x in ch)
                i += step
            for c, f in buf:
                if out and out[-1][1] == f: out[-1][0].append(c)
                else: out.append(([c], f))
            runs = [(b"".join(struct.pack("<H", c) for c in cs_).decode("utf-16le", "replace"), f) for cs_, f in out]
            mark = ""
            if shape["head"] == 2 and shape["hid"] and shape["hid"] <= len(nums): mark = numb.mark(shape["hid"], shape["level"], nums[shape["hid"] - 1])
            elif shape["head"] == 3 and shape["hid"] and shape["hid"] <= len(bullets): mark = bullets[shape["hid"] - 1]
            res = {"runs": runs, "align": shape["align"], "left": shape["left"], "mark": mark, "tables": [], "objs": 0}
            for k in node["kids"]:
                if k["tag"] != 71: continue
                kind = k["d"][:4][::-1]
                if kind == b"tbl ": res["tables"].append(table(k))
                elif kind == b"gso ":
                    res["objs"] += 1
                    res.setdefault("boxes", []).extend(textbox(k))
            return res

        def textbox(k):
            out = []
            for c in k["kids"]:
                if c["tag"] == 66: out.append(para(c))
                else: out.extend(textbox(c))
            return out

        def table(k):
            t = {"cells": [], "rows": 0, "cols": 0}
            cell = None
            for c in k["kids"]:
                if c["tag"] == 77: t["rows"], t["cols"] = struct.unpack_from("<HH", c["d"], 4); cell = None; seen = True
                elif c["tag"] == 72 and t["rows"]:
                    prop, = struct.unpack_from("<I", c["d"], 4)
                    col, row, cs, rs, width, _h = struct.unpack_from("<HHHHII", c["d"], 8)
                    cell = {"r": row, "c": col, "cs": cs, "rs": rs, "w": width / 75, "va": (prop >> 5) & 3, "paras": []}; t["cells"].append(cell)
                elif c["tag"] == 66 and cell is not None: cell["paras"].append(para(c))
            return t

        return [para(k) for k in root["kids"] if k["tag"] == 66]
    finally:
        ole.close()


# ── hwpx ──
def read_hwpx(path):
    z = zipfile.ZipFile(path)
    ln = lambda e: etree.QName(e).localname if isinstance(e.tag, str) else ""
    head = etree.fromstring(z.read("Contents/header.xml"))
    chars, paras, nums, bullets = {}, {}, {}, {}
    for e in head.iter():
        n = ln(e)
        if n == "charPr":
            u = next((c for c in e if ln(c) == "underline"), None)
            chars[e.get("id")] = (any(ln(c) == "bold" for c in e), any(ln(c) == "italic" for c in e), u is not None and u.get("type") == "BOTTOM")
        elif n == "paraPr":
            al = next((c.get("horizontal") for c in e.iter() if ln(c) == "align"), None)
            h = next((c for c in e.iter() if ln(c) == "heading"), None)
            left = next((float(c.get("value") or 0) for c in e.iter() if ln(c) == "left"), 0)
            paras[e.get("id")] = {"align": {"LEFT": "left", "RIGHT": "right", "CENTER": "center"}.get(al), "left": left / 100, "head": {"NUMBER": 2, "BULLET": 3}.get(h.get("type") if h is not None else "", 0), "level": int(h.get("level") or 0) if h is not None else 0, "hid": h.get("idRef") if h is not None else ""}
        elif n == "numbering":
            nums[e.get("id")] = [(c.text or "", HWPX_KIND.get(c.get("numFormat"), 0)) for c in e if ln(c) == "paraHead"]
        elif n == "bullet": bullets[e.get("id")] = e.get("char") or ""
    numb = Numbering()

    def text_of(t):
        out = t.text or ""
        for c in t:
            out += {"lineBreak": "\n", "tab": "    ", "nbSpace": " ", "fwSpace": " ", "hyphen": "-"}.get(ln(c), "") + (c.tail or "")
        return out

    def para(p):
        s = paras.get(p.get("paraPrIDRef"), {"align": None, "left": 0, "head": 0, "level": 0, "hid": ""})
        res = {"runs": [], "align": s["align"], "left": s["left"], "mark": "", "tables": [], "objs": 0}
        if s["head"] == 2 and s["hid"] in nums: res["mark"] = numb.mark(s["hid"], s["level"], nums[s["hid"]])
        elif s["head"] == 3: res["mark"] = bullets.get(s["hid"], "")
        for r in p:
            if ln(r) != "run": continue
            f = chars.get(r.get("charPrIDRef"), (False,) * 3)
            for c in r:
                if ln(c) == "t": res["runs"].append((text_of(c), f))
                elif ln(c) == "tbl": res["tables"].append(table(c))
                elif ln(c) in ("pic", "rect", "container", "ellipse", "line"):
                    res["objs"] += 1
                    res.setdefault("boxes", []).extend(para(q) for q in c.iter() if ln(q) == "p")
        return res

    def table(t):
        out = {"rows": int(t.get("rowCnt")), "cols": int(t.get("colCnt")), "cells": []}
        for tr in t:
            if ln(tr) != "tr": continue
            for tc in tr:
                if ln(tc) != "tc": continue
                g = {ln(c): c for c in tc}
                sl = g["subList"]
                out["cells"].append({"r": int(g["cellAddr"].get("rowAddr")), "c": int(g["cellAddr"].get("colAddr")), "cs": int(g["cellSpan"].get("colSpan")), "rs": int(g["cellSpan"].get("rowSpan")), "w": int(g["cellSz"].get("width")) / 75,
                                     "va": {"CENTER": 1, "BOTTOM": 2}.get(sl.get("vertAlign"), 0), "paras": [para(p) for p in sl if ln(p) == "p"]})
        return out

    secs = sorted((n for n in z.namelist() if re.match(r"Contents/section\d+\.xml$", n)), key=lambda n: int(re.sub(r"\D", "", n)))
    return [para(p) for s in secs for p in etree.fromstring(z.read(s)) if ln(p) == "p"]


# ── 본문 구간 자르기 ──
ptext = lambda p: "".join(t for t, _ in p["runs"])
SUBJ = re.compile(r"^\s*제\s*목\s*[:：]")
SUBJ_ANY = re.compile(r"제\s*목\s*[:：]")
ATT = re.compile(r"^\s*(?:붙\s*임|첨\s*부(?:\s*서\s*류)?|별\s*첨)\s*(?:[:：]|\d|\s{2,}|$)")
SIGN = re.compile(r"^\s*(?:(?:주식회사|㈜|\(주\))\s*)?한\s*국\s*환\s*경\s*안\s*전\s*연\s*구\s*원\s*(?:㈜|\(주\))?\s*(?:대\s*표\s*이\s*사.*|장?\s*)$|^\s*대\s*표\s*이\s*사\s|^\s*담\s*당\s*[:：]|^\s*시\s*행\s*[:：]")


def table_text(t): return "\n".join(ptext(p) + "".join(table_text(x) for x in p["tables"]) for c in t["cells"] for p in c["paras"])


def split_body(ps):
    start = None
    for i, p in enumerate(ps):
        if any(SUBJ.match(l) for t in p["tables"] for l in table_text(t).split("\n")) or SUBJ.match(ptext(p)):
            start = i + 1; break
    if start is None: return None
    body, att, mode = [], [], "body"
    for p in ps[start:]:
        s = ptext(p)
        if SIGN.match(s) and not p["tables"]: mode = "end"; break
        if mode == "body" and ATT.match(s) and not p["tables"]: mode = "att"
        (body if mode == "body" else att).append(p)
    blank = lambda p: not (ptext(p).strip() or p["tables"])
    while body and blank(body[0]): body.pop(0)
    while body and blank(body[-1]): body.pop()
    subject = " ".join(ptext(ps[start - 1]).split("\n") + [table_text(t) for t in ps[start - 1]["tables"]])
    return {"body": body, "att": att, "end": mode == "end", "subject": SUBJ_ANY.split(subject, maxsplit=1)[-1]}


def attach_items(att):
    out = []
    for p in att:
        for line in (p["mark"] + " " + ptext(p)).split("\n"):
            s = re.sub(r"^\s*(?:붙\s*임|첨\s*부(?:\s*서\s*류)?|별\s*첨)\s*[:：]?", "", line, count=1) if not out else line
            s = re.sub(r"\s+", " ", s).strip()
            s = re.sub(r"\s*끝\s*\.?$", "", s)
            if not s: continue
            m = re.match(r"^(\d{1,2})\s*[.)]\s*(.+)$", s)
            if m or not out or re.search(r"\d\s*(?:부|매|식|건)\s*\.?$", out[-1]): out.append(m.group(2) if m else s)
            else: out[-1] += " " + s
        for t in p["tables"]: out.append("[표]" + re.sub(r"\s+", " ", table_text(t)))
    return out


# ── HTML ──
ITEM = re.compile(r"^\s*(?:\d{1,2}[.)]|[가-하][.)]|\(\d{1,2}\)|\([가-하]\)|[①-⑳㉮-㉻]|[-–•·○□■▪※*◦ㅇ▶►o]\s?)")


def runs_html(runs):
    out = ""
    for t, (b, i, u) in runs:
        x = escape(t, quote=False).replace("\n", "<br>")
        x = re.sub(r"\\(?=\s*\d)", "￦", x)  # 한글 글꼴에서 원화 기호로 보이던 역슬래시
        x = re.sub(r" {2,}", lambda m: "&nbsp;" * (len(m.group()) - 1) + " ", x)
        if not t.strip(): out += x; continue
        if u: x = f"<u>{x}</u>"
        if i: x = f"<i>{x}</i>"
        if b: x = f"<b>{x}</b>"
        out += x
    return out


def lstrip_runs(runs):
    runs, n = [list(r) for r in runs], 0
    while runs:
        s = runs[0][0].lstrip(" \u3000\xa0"); n += len(runs[0][0]) - len(s); runs[0][0] = s
        if s: break
        runs.pop(0)
    while runs:
        runs[-1][0] = runs[-1][0].rstrip()
        if runs[-1][0]: break
        runs.pop()
    return [tuple(r) for r in runs], n


def table_html(t, warn):
    colw = [0] * t["cols"]
    for c in sorted(t["cells"], key=lambda c: c["cs"]):
        if c["cs"] == 1: colw[c["c"]] = max(colw[c["c"]], c["w"])
    for c in t["cells"]:
        miss = [i for i in range(c["c"], min(t["cols"], c["c"] + c["cs"])) if not colw[i]]
        rest = c["w"] - sum(colw[c["c"]:c["c"] + c["cs"]])
        for i in miss: colw[i] = max(1, rest / len(miss))
    # 금액·날짜처럼 끊으면 안 되는 낱말이 들어갈 최소 폭을 확보한다(모자라면 넉넉한 열에서 덜어 온다)
    need = [0] * t["cols"]
    wide = lambda x: sum(13 if ord(ch) > 0x2000 else 7.6 for ch in x)
    for c in t["cells"]:
        if c["cs"] == 1:
            need[c["c"]] = max([need[c["c"]]] + [wide(tok) + 16 for q in c["paras"] for tok in re.findall(r"[\d,.%~]+원?", ptext(q))])
    goal = min(620, max(sum(colw), sum(need)))
    k = goal / (sum(colw) or 1); colw = [w * k for w in colw]
    lack = sum(max(0, n - w) for n, w in zip(need, colw)); spare = sum(max(0, w - n) for n, w in zip(need, colw))
    if lack and spare < lack and goal < 620:
        grow = min(620 / goal, 1 + (lack - spare) / goal); colw = [w * grow for w in colw]
        lack = sum(max(0, n - w) for n, w in zip(need, colw)); spare = sum(max(0, w - n) for n, w in zip(need, colw))
    if lack and spare:
        f = min(1, lack / spare); colw = [n if w < n else w - (w - n) * f for n, w in zip(need, colw)]
    total = sum(colw) or 1
    scale = min(1, 620 / total)
    rows = []
    for r in range(t["rows"]):
        tds = ""
        for c in sorted((c for c in t["cells"] if c["r"] == r), key=lambda c: c["c"]):
            al = next((p["align"] for p in c["paras"] if ptext(p).strip()), None) or "left"
            lines = []
            for p in c["paras"]:
                rs, _ = lstrip_runs(([(p["mark"] + " ", (False,) * 3)] if p["mark"] else []) + p["runs"])
                lines.append(runs_html(rs))
                if p["tables"]: warn.append("표 안의 표"); lines += [escape(x) for x in "\n".join(table_text(x) for x in p["tables"]).split("\n")]
            while len(lines) > 1 and not lines[-1]: lines.pop()
            while len(lines) > 1 and not lines[0]: lines.pop(0)
            w = sum(colw[c["c"]:c["c"] + c["cs"]]) * scale
            span = (f' colspan="{c["cs"]}"' if c["cs"] > 1 else "") + (f' rowspan="{c["rs"]}"' if c["rs"] > 1 else "")
            tds += f'<td{span} style="border:1px solid #333;padding:4px 6px;text-align:{al};vertical-align:{["top", "middle", "bottom", "top"][c["va"]]};width:{w:.0f}px;word-break:break-all;">{"<br>".join(lines) or "&nbsp;"}</td>'
        rows.append(f"<tr>{tds}</tr>")
    pct = max(20, min(100, round(total * scale / 620 * 100)))
    return f'<table data-w="{pct}" style="border-collapse:collapse;margin:8px auto;width:{pct}%;table-layout:fixed"><tbody>{"".join(rows)}</tbody></table>'


def body_html(body, warn):
    out, last_text, prev = [], False, ""
    for p in body:
        raw = ptext(p)
        plain = (p["mark"] + " " if p["mark"] else "") + raw
        if re.sub(r"[\s\-–—]", "", plain) == "아래" or re.sub(r"[\s\-–—]", "", plain) == "다음":
            word = re.sub(r"[\s\-–—]", "", plain)
            out.append(f'<div style="text-align:center">-&nbsp;&nbsp;{word[0]}&nbsp;&nbsp;&nbsp;{word[1]}&nbsp;&nbsp;-</div>'); last_text = False
        elif raw.strip():
            runs, lead = lstrip_runs(p["runs"])
            unit = bool(p["tables"]) and lead > 10  # 표와 같은 문단의 글자(단위 표기)는 표 위 오른쪽에 둔다
            if last_text and (lead >= 6 or (lead >= 1 and not re.search(r"[.:다]$", prev))) and not p["mark"] and not ITEM.match(raw) and p["align"] in (None, "left") and not p["tables"] and "\n" not in raw:
                # 손으로 줄을 바꾸고 공백으로 맞춘 이어지는 줄 — 앞 문단에 잇는다
                prev = raw.strip(); out[-1] = out[-1][:-6] + " " + runs_html(runs) + "</div>"
                continue
            if p["mark"]: runs = [(p["mark"] + " ", (False,) * 3)] + runs
            px = round((p["left"] + (0 if unit or p["align"] in ("center", "right") else lead * 5)) / 0.75)
            st = []
            if unit: st.append("text-align:right")
            elif p["align"] in ("center", "right"): st.append("text-align:" + p["align"])
            elif px >= 8: st.append(f"margin-left:{min(px, 120)}px")
            out.append("<div" + (f' style="{";".join(st)}"' if st else "") + f">{runs_html(runs)}</div>"); last_text = not unit; prev = raw.strip()
        elif not p["tables"]:
            if out and out[-1] != "<div><br></div>": out.append("<div><br></div>")
            last_text = False
        for t in p["tables"]: out.append(table_html(t, warn)); last_text = False
        if p["objs"]: warn.append("그림·도형 있음")
        for b in p.get("boxes", []):
            if ptext(b).strip(): warn.append("글상자 글자: " + ptext(b).strip()[:20])
    return "".join(out)


def convert(path):
    """{html, att(붙임 목록), raw(PDF 대조용 제목·붙임 원문), warn} 을 돌려준다."""
    path = Path(path)
    warn = []
    ps = read_hwpx(path) if path.suffix.lower() == ".hwpx" else read_hwp(path)
    s = split_body(ps)
    if not s:
        return {"html": "", "att": [], "raw": "", "warn": ["제목 줄을 찾지 못함"]}
    if not s["end"]:
        warn.append("서명 줄을 찾지 못함")
    raw = s["subject"] + "\n" + "\n".join(p["mark"] + ptext(p) + "".join(table_text(t) for t in p["tables"]) for p in s["att"])
    return {"html": body_html(s["body"], warn), "att": attach_items(s["att"]), "raw": raw, "warn": sorted(set(warn))}
