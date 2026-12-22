# -*- coding: utf-8 -*-
"""과거 이관 공문의 본문·붙임을 대장(official_letters.body_html·attach_items, 400)에 채운다.

import_letters.py 로 등록한 공문만 대상이고 제목·번호·파일·발송 상태는 건드리지 않는다(메일·알림 없음).
한글 원본을 letter_body.py 로 바꾼 뒤 같은 공문의 발송 PDF 글자와 비교해
  같으면 body_check='pdf', PDF 가 없거나 글자를 읽지 못하면 'none' 으로 넣고, 다르면 넣지 않고 목록만 출력한다.
한글과 PDF 의 문구가 원래 다르면 --fix 파일로 PDF 문구에 맞춘다: {"공문번호": [["원래 글자", "바꿀 글자"], …]}

사용(터널과 PGUSER·PGPASSWORD·PGDATABASE 준비는 import_letters.py 와 같다):
    python scripts/import_letter_bodies.py --dry-run [--fix fixes.json] [--out result.json]
    python scripts/import_letter_bodies.py [--fix fixes.json] [--force]
"""
import argparse
import difflib
import json
import re
import sys
import unicodedata
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from html import unescape

import import_letters as il
import letter_body

SIGN_RE = re.compile(r"(주식회사|㈜)?\s*한\s*국\s*환\s*경\s*안\s*전\s*연\s*구\s*원[^\n]{0,8}대\s*표\s*이\s*사|담\s*당\s*[:：].{0,60}대\s*표")


def norm(value: str) -> str:
    return re.sub(r"[^0-9A-Za-z가-힣]", "", unicodedata.normalize("NFKC", value))


def strip_html(html: str) -> str:
    return unescape(re.sub(r"<[^>]+>", " ", html))


def pdf_text(path: str) -> str | None:
    """발송 PDF 의 제목~서명 앞 글자. 글자가 없는 스캔본이면 None."""
    import pymupdf  # noqa: PLC0415

    with pymupdf.open(path) as doc:
        text = "\n".join(page.get_text(sort=True) for page in doc)
    m = re.search(r"제\s*목\s*[:：]", text)
    if not m:
        return None
    text = text[m.end():]
    end = SIGN_RE.search(text)
    text = text[: end.start()] if end else text
    return text if len(norm(text)) > 30 else None


def long_numbers(value: str) -> Counter:
    return Counter(re.findall(r"\d[\d,]{3,}\d", unicodedata.normalize("NFKC", value)))


def convert_one(job: dict) -> dict:
    """원본 한 건을 바꾸고 PDF 와 비교한다. 글자 순서는 표 칸을 읽는 순서에 따라 달라 글자별 개수로 비교한다."""
    try:
        res = letter_body.convert(job["src"])
        for old, new in job["fixes"]:
            if old not in res["html"] + "\n".join(res["att"]) + res["raw"]:
                raise ValueError(f"보정할 글자를 찾지 못함: {old}")
            res["html"] = res["html"].replace(old, new)
            res["att"] = [a.replace(old, new) for a in res["att"]]
            res["raw"] = res["raw"].replace(old, new)
        res["check"], res["diff"] = "none", None
        text = pdf_text(job["pdf"]) if job["pdf"] else None
        if text:
            mine = strip_html(res["html"]) + "\n" + res["raw"]
            a, b = norm(text), norm(mine)
            miss, extra = Counter(a) - Counter(b), Counter(b) - Counter(a)
            lost = long_numbers(text) - long_numbers(mine)
            if miss or extra or lost:
                ops = difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
                res["diff"] = {
                    "miss": "".join(sorted(miss.elements())), "extra": "".join(sorted(extra.elements())), "numbers": sorted(lost.elements()),
                    "where": [(a[max(0, i - 10):i], a[i:j], b[x:y]) for k, i, j, x, y in ops if k != "equal"][:12],
                }
            else:
                res["check"] = "pdf"
        return {**job, **res}
    except Exception as e:  # noqa: BLE001
        return {**job, "html": "", "att": [], "warn": [f"오류 {e}"], "check": "none", "diff": None}


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="과거 이관 공문 본문 적재")
    ap.add_argument("--dry-run", action="store_true", help="변환·대조 결과만 출력")
    ap.add_argument("--force", action="store_true", help="이미 본문이 있어도 변환 결과가 달라졌으면 다시 넣는다")
    ap.add_argument("--fix", help="한글 문구를 PDF 문구에 맞추는 보정 JSON")
    ap.add_argument("--out", help="변환 결과 JSON 저장 경로(거래처 정보 포함 — 저장소 밖에 둘 것)")
    ap.add_argument("--set-no", action="append", default=[], metavar="폴더제목 일부=공문번호", help="폴더 번호가 잘못된 공문의 번호를 지정(반복 가능)")
    ap.add_argument("--pg-conn", default="host=localhost port=15432 sslmode=require")
    ap.add_argument("--tenant", default="kesi")
    ap.add_argument("--group", default="kesi-group")
    args = ap.parse_args()

    sink = il.DirectSink("", args.pg_conn, args.tenant, args.group)
    fixes: dict[str, list] = json.load(open(args.fix, encoding="utf-8")) if args.fix else {}
    units = list(il.iter_letters(il.SOURCE_ROOT, None))
    for spec in args.set_no:
        part, _, no = spec.rpartition("=")
        targets = [u for u in units if part and part in u["title"]]
        if len(targets) != 1:
            print(f"--set-no 대상이 올바르지 않습니다: {spec}")
            sys.exit(1)
        targets[0]["no"] = no
    for u in units:
        src = u["hwp"] or u["hwpx"]
        u["meta"] = il.parse_letter_meta(src) if src else {"issueDate": None}
    il.classify(units, sink.ledger())

    imported = set(json.loads(sink.psql("SELECT coalesce(json_agg(letter_no), '[]') FROM official_letters WHERE tenant_id = app_tenant_id() AND source = 'imported';")))
    jobs: dict[str, dict] = {}
    # 최상위에 흩어진 사본보다 연도 폴더의 파일을 쓴다
    for u in sorted(units, key=lambda u: u["where"] == "(최상위)"):
        no = u.get("movedTo") or u["no"]
        src = u["hwp"] or u["hwpx"]
        if u["status"] == "registered" and no in imported and src and no not in jobs:
            jobs[no] = {"no": no, "title": u["title"], "src": str(src), "pdf": str(u["pdf"] or ""), "fixes": fixes.get(no, [])}
    with ProcessPoolExecutor(8) as ex:
        results = list(ex.map(convert_one, jobs.values(), chunksize=4))
    if args.out:
        json.dump(results, open(args.out, "w", encoding="utf-8"), ensure_ascii=False)

    failed = [r for r in results if not r["html"]]
    differ = [r for r in results if r["html"] and r["diff"]]
    ready = [r for r in results if r["html"] and not r["diff"]]
    print(f"이관 공문 {len(imported)} · 한글 원본 있음 {len(jobs)} · PDF 와 같음 {sum(r['check'] == 'pdf' for r in ready)} · 대조 못 함 {sum(r['check'] == 'none' for r in ready)} · 다름 {len(differ)} · 실패 {len(failed)}")
    print("한글 원본 없음:", ", ".join(sorted(imported - jobs.keys())) or "-")
    for r in failed:
        print(f"실패 [{r['no']}] {r['warn']}")
    for r in differ:
        print(f"다름 [{r['no']}] {r['title']}\n    누락 {r['diff']['miss']!r} · 추가 {r['diff']['extra']!r} · 숫자 {r['diff']['numbers']}\n    " + "\n    ".join(map(str, r["diff"]["where"])))
    if args.dry_run or not ready:
        return

    q = il.sql_literal
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    rows = ",\n".join(f"({q(r['no'])}, {q(r['html'])}, {q(json.dumps(r['att'], ensure_ascii=False))}::jsonb, {q(r['check'])})" for r in ready)
    out = sink.psql(
        "BEGIN;\n"
        f"WITH src(letter_no, body_html, attach_items, body_check) AS (VALUES {rows}), "
        "upd AS (UPDATE official_letters l SET body_html = s.body_html, attach_items = s.attach_items, body_check = s.body_check "
        "FROM src s WHERE l.tenant_id = app_tenant_id() AND l.letter_no = s.letter_no AND l.source = 'imported' "
        f"AND {'(l.body_html, l.attach_items, l.body_check) IS DISTINCT FROM (s.body_html, s.attach_items, s.body_check)' if args.force else 'l.body_html IS NULL'} RETURNING l.letter_id, l.letter_no, l.body_check, length(l.body_html) AS len), "
        "aud AS (INSERT INTO audit_log (actor_user_id, action, target_table, target_id, before_json, after_json, created_at) "
        "SELECT NULL, 'letter_import_body', 'official_letters', letter_id, NULL, "
        f"jsonb_build_object('letterNo', letter_no, 'bodyCheck', body_check, 'length', len), {q(now)} FROM upd) "
        "SELECT count(*) FROM upd;\nCOMMIT;\n"
    )
    print(f"완료 — 본문 저장 {out}건")


if __name__ == "__main__":
    main()
