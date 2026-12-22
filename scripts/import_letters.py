# -*- coding: utf-8 -*-
"""
과거 발송 공문 백필 — V: 드라이브의 발신 공문을 MCM 공문 대장(official_letters)으로 이관한다.

  소스: V:\\업무자료\\각종보고양식\\대외공문 일람\\발신 공문\\{연도}\\({공문번호}){제목}\\ 폴더
        (일부는 연도 폴더 루트에 hwp/pdf 파일이 직접 있음 — 파일 단위도 스캔)
  파싱: 폴더/파일명에서 공문번호·제목, hwp 원문(olefile+zlib)에서 수신/참조/시행일/담당자를
        베스트에포트로 추출. 실패 필드는 빈 값 → 앱의 '발송공문' 탭 수신처 편집에서 사후 보완.
  분류: 대장(official_letters)·결재 문서(approval_docs)와 번호뿐 아니라 제목·시행일까지 대조해
        등록됨 / 신규 / 확인 필요로 나눈다. 확인 필요(같은 번호 다른 공문, 폴더끼리 번호 중복,
        다른 번호의 공문이 섞인 폴더, 본문 시행번호 불일치)는 등록하지 않고 목록만 출력한다.
  저장: 앱의 /api/letters/import 와 같은 규칙 — S3 letters/{연도}/{공문번호}/, source=imported,
        send_status=archived(메일·알림 없음), 감사 로그 letter_import. 재실행해도 중복되지 않는다.

사용:
  (A) direct 모드 — S3(boto3)+DB(psql) 직접 적재. 세션이 필요 없고 위 분류를 모두 한다(권장):
      scripts\\db-tunnel.ps1 로 터널을 열고 PGUSER·PGPASSWORD·PGDATABASE 환경변수를 준비한 뒤
      python scripts/import_letters.py --direct --dry-run          # 분류표와 추출 결과만
      AWS_PROFILE=mcm-kesi-staging python scripts/import_letters.py --direct [--only 2026-대외-01038]
      회사 값은 --tenant/--group(기본 kesi/kesi-group)으로 연결마다 설정한다(392 엄격 RLS).
      폴더 밖에 흩어진 붙임은 --attach "2021-대외-00003=V:\\...\\대금청구서.pdf" 로 더한다(반복 가능).
  (B) API 모드 — 앱 경유(대장 대조 없음, 번호가 이미 있으면 서버가 건너뜀):
      python scripts/import_letters.py --base-url https://koensain.app --cookie "authjs.session-token=..." [--year 2026] [--dry-run]
      세션 쿠키는 브라우저 개발자도구에서 복사(approval.manage 권한 계정).
"""

import argparse
import difflib
import json
import os
import re
import struct
import subprocess
import sys
import unicodedata
import uuid
import zipfile
import zlib
from collections import Counter
from datetime import datetime, timezone
from html import unescape
from pathlib import Path

# Windows 콘솔(cp949) 대비 — 출력 인코딩 고정
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

try:
    import olefile
except ImportError:
    print("pip install olefile 후 실행하세요.")
    sys.exit(1)

try:
    import requests
except ImportError:
    print("pip install requests 후 실행하세요.")
    sys.exit(1)

SOURCE_ROOT = Path(r"V:\업무자료\각종보고양식\대외공문 일람\발신 공문")
LETTER_NO_RE = re.compile(r"\((\d{4}-대외-\d+)\)\s*(.+?)$")
BODY_NO_RE = re.compile(r"시\s*행[^\n]{0,12}?(\d{4})\s*-\s*대\s*외\s*-\s*(\d+)")
MAIN_EXTS = (".hwp", ".hwpx", ".pdf")
JUNK_EXTS = {".bak", ".log", ".db", ".tmp"}

# ── hwp 텍스트 추출(HWP 5.x BodyText 레코드 파싱 — 세션 검증 완료 파서) ──


def extract_hwp_text(path: Path) -> list[str]:
    ole = olefile.OleFileIO(str(path))
    try:
        header = ole.openstream("FileHeader").read()
        compressed = bool(header[36] & 1)
        out: list[str] = []
        for entry in ole.listdir():
            if entry[0] != "BodyText":
                continue
            data = ole.openstream(entry).read()
            if compressed:
                data = zlib.decompress(data, -15)
            i = 0
            while i < len(data):
                hdr = struct.unpack("<I", data[i : i + 4])[0]
                tag = hdr & 0x3FF
                size = (hdr >> 20) & 0xFFF
                i += 4
                if size == 0xFFF:
                    size = struct.unpack("<I", data[i : i + 4])[0]
                    i += 4
                if tag == 67:  # PARA_TEXT
                    text = ""
                    j = 0
                    payload = data[i : i + size]
                    while j < len(payload) - 1:
                        ch = struct.unpack("<H", payload[j : j + 2])[0]
                        if ch in (10, 13):
                            text += "\n"
                            j += 2
                        elif ch < 32:
                            j += 16 if ch in (1, 2, 3, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23) else 2
                        else:
                            text += chr(ch)
                            j += 2
                    out.append(text)
                i += size
        return out
    finally:
        ole.close()


def extract_hwpx_text(path: Path) -> list[str]:
    """hwpx(zip+xml) 본문 문단 텍스트."""
    out: list[str] = []
    with zipfile.ZipFile(path) as z:
        for name in sorted(n for n in z.namelist() if re.match(r"Contents/section\d+\.xml$", n)):
            for para in z.read(name).decode("utf-8", "replace").split("</hp:p>"):
                out.append(unescape("".join(re.findall(r"<hp:t(?:\s[^>]*)?>([^<]*)", para))))
    return out


LABEL_RE = re.compile(r"^\s*(수\s*신|참\s*조|발\s*신|시\s*행|담\s*당)\s*:\s*(.*)$")


def parse_letter_meta(hwp_path: Path) -> dict:
    """hwp·hwpx 원문에서 수신/참조/시행일/담당/유형을 베스트에포트 파싱."""
    meta: dict = {"letterKind": "general", "recipients": [], "ccRefs": [], "issueDate": None, "drafterName": None}
    try:
        paras = extract_hwpx_text(hwp_path) if hwp_path.suffix.lower() == ".hwpx" else extract_hwp_text(hwp_path)
    except Exception as e:  # noqa: BLE001
        print(f"    ! hwp 파싱 실패({e}) — 메타 없이 등록")
        return meta
    lines: list[str] = []
    for p in paras:
        lines.extend(p.split("\n"))
    body_no = BODY_NO_RE.search("\n".join(lines))
    meta["bodyNo"] = f"{body_no.group(1)}-대외-{body_no.group(2)}" if body_no else None
    saw_balsin = False
    for line in lines:
        m = LABEL_RE.match(line)
        if not m:
            continue
        label = re.sub(r"\s+", "", m.group(1))
        value = m.group(2).strip()
        if label == "발신":
            saw_balsin = True
            meta["letterKind"] = "proof"
        elif label == "수신" and value:
            # 일반형: 수신 = 기관명. 내용증명형(발신 등장 후)의 수신은 주소라 스킵.
            if not saw_balsin:
                meta["recipients"].append({"name": "", "facilityName": value, "email": ""})
        elif label == "참조" and value:
            # "발전운영실 발전운영그룹 김은지 사원" → 부서(앞) + 성명·직함(뒤 2토큰) 근사 분리
            toks = value.split()
            if len(toks) >= 2:
                meta["ccRefs"].append({
                    "name": toks[-2] if len(toks) >= 2 else value,
                    "title": toks[-1] if len(toks) >= 2 else "",
                    "deptName": " ".join(toks[:-2]),
                    "email": "",
                })
            else:
                meta["ccRefs"].append({"name": value, "email": ""})
        elif label == "시행":
            dm = re.search(r"\(\s*(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})\s*\.?\s*\)", value)
            if dm:
                meta["issueDate"] = f"{dm.group(1)}-{int(dm.group(2)):02d}-{int(dm.group(3)):02d}"
        elif label == "담당" and not meta["drafterName"]:
            # 하단 고정부 형식: "이 재 영 부장   대 표 이 사 : 이 유 억" — 앞쪽 성명만
            dm = re.match(r"((?:[가-힣]\s*){2,4}?)\s*(?:부장|차장|과장|대리|사원|팀장|이사|상무|전무)\b", value)
            if dm:
                name = re.sub(r"\s+", "", dm.group(1))
                if 2 <= len(name) <= 4:
                    meta["drafterName"] = name
    return meta


def is_junk(f: Path) -> bool:
    return f.name.startswith("~$") or f.suffix.lower() in JUNK_EXTS


def make_unit(where: str, letter_no: str, title: str, files: list[Path], nested: int = 0) -> dict:
    """공문 1건 — 본체 hwp/hwpx/pdf(파일명에 공문번호 포함)와 나머지 첨부를 분류."""
    unit: dict = {"where": where, "no": letter_no, "title": title, "hwp": None, "hwpx": None, "pdf": None, "attach": [], "nested": nested, "issues": []}
    for f in files:
        if is_junk(f):
            continue
        slot = f.suffix.lower().lstrip(".")
        if letter_no in f.name and f.suffix.lower() in MAIN_EXTS and unit[slot] is None:
            unit[slot] = f
        else:
            unit["attach"].append(f)
            other = LETTER_NO_RE.search(f.stem)
            if other and other.group(1) != letter_no:
                unit["issues"].append(f"다른 번호의 공문 파일이 섞임({f.name})")
    return unit


def iter_letters(root: Path, year_filter: str | None, excluded: set[Path] = frozenset()):
    """최상위와 연도 폴더의 공문 단위를 산출한다. 하위 폴더 파일은 올리지 않고 개수만 알린다."""
    places = [root] + sorted(d for d in root.iterdir() if d.is_dir() and re.fullmatch(r"\d{4}", d.name))
    for place in places:
        if year_filter and place.name != year_filter:
            continue
        where = "(최상위)" if place == root else place.name
        loose: dict[str, tuple[str, str, list[Path]]] = {}
        for entry in sorted(place.iterdir()):
            is_dir = entry.is_dir()
            m = LETTER_NO_RE.match(entry.name if is_dir else entry.stem)
            if not m:
                continue
            letter_no, title = m.group(1), re.sub(r"\.(hwpx?|pdf)$", "", m.group(2).strip())
            if is_dir:
                files = sorted(entry.rglob("*"))
                yield make_unit(where, letter_no, title, [f for f in files if f.is_file() and f.parent == entry and f not in excluded], sum(f.is_file() and f.parent != entry for f in files))
            elif not is_junk(entry):
                # 루트 산재 파일 — 번호·제목이 같은 hwp/hwpx/pdf 를 한 건으로 묶는다
                loose.setdefault(letter_no + norm_title(title), (letter_no, title, []))[2].append(entry)
        for letter_no, title, files in loose.values():
            yield make_unit(where, letter_no, title, files)


def norm_title(value: str | None) -> str:
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", value or "")).lower()


def find_moved(u: dict, ledger: dict[str, dict]) -> str | None:
    """번호 충돌 정리로 폴더와 다른 번호에 등록된 이관 공문 — 제목과 시행일이 모두 같아야 한다."""
    if not u["meta"]["issueDate"]:
        return None
    for no, row in ledger.items():
        if row["source"] == "imported" and row["issue_date"] == u["meta"]["issueDate"] and norm_title(row["title"]) == norm_title(u["title"]):
            return no
    return None


def classify(units: list[dict], ledger: dict[str, dict] | None) -> None:
    """unit["status"] 를 registered | new | review 로 정한다. ledger 는 번호 → {title, issue_date, source}."""
    for u in units:
        row = (ledger or {}).get(u["no"])
        if not row:
            if moved := find_moved(u, ledger or {}):
                u["status"], u["movedTo"] = "registered", moved
            continue
        same = difflib.SequenceMatcher(None, norm_title(row["title"]), norm_title(u["title"])).ratio() >= 0.9
        dates_differ = bool(row["issue_date"] and u["meta"]["issueDate"] and row["issue_date"] != u["meta"]["issueDate"])
        if same and not dates_differ:
            u["status"] = "registered"
        elif moved := find_moved(u, ledger or {}):
            u["status"], u["movedTo"] = "registered", moved
        else:
            u["issues"].append(f"번호는 같고 내용이 다른 공문이 대장에 있음({row['source']} · {row['issue_date']} · {row['title']})")
    pending = Counter(u["no"] for u in units if u.get("status") != "registered")
    for u in units:
        if u.get("status") == "registered":
            continue
        if pending[u["no"]] > 1:
            u["issues"].append("폴더 안에서 번호가 겹침")
        body_no = u["meta"].get("bodyNo")
        if body_no and body_no != u["no"]:
            u["issues"].append(f"본문 시행번호가 다름({body_no})")
        if not (u["hwp"] or u["hwpx"] or u["pdf"]):
            u["issues"].append("공문 본체 파일 없음")
        u["status"] = "review" if u["issues"] else "new"


PATH_UNSAFE_RE = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')


def sanitize_segment(value: str) -> str:
    """frontend sanitizeFilename 과 동일 규칙(NFKC + 경로 불용문자 → _)."""
    v = unicodedata.normalize("NFKC", value or "")
    v = PATH_UNSAFE_RE.sub("_", v).strip()
    v = re.sub(r"\s+", " ", v)
    if v in ("", ".", ".."):
        raise ValueError("잘못된 파일명입니다.")
    return v[:200]


def sql_literal(v) -> str:
    return "NULL" if v is None else "'" + str(v).replace("'", "''") + "'"


class DirectSink:
    """direct 모드 — S3 업로드(boto3) + 대장 등록(psql). 저장 규칙은 insertImportedLetter 와 같다."""

    CONTENT_TYPES = {".hwp": "application/x-hwp", ".hwpx": "application/vnd.hancom.hwpx", ".pdf": "application/pdf"}

    def __init__(self, bucket: str, pg_conn: str, tenant: str, group: str):
        self.bucket = bucket
        self.pg_conn = pg_conn
        self.preamble = f"SET app.tenant_id = {sql_literal(tenant)};\nSET app.group_id = {sql_literal(group)};\n"
        self._s3 = None

    @property
    def s3(self):
        if self._s3 is None:
            import boto3  # noqa: PLC0415

            self._s3 = boto3.client("s3")
        return self._s3

    def psql(self, sql: str) -> str:
        out = subprocess.run(
            ["psql", self.pg_conn, "-w", "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"],
            input=self.preamble + sql, capture_output=True, text=True, encoding="utf-8", errors="replace",
            env={**os.environ, "PGCLIENTENCODING": "UTF8"},
        )
        if out.returncode != 0:
            raise RuntimeError(out.stderr.strip()[:300])
        return out.stdout.strip()

    def ledger(self) -> dict[str, dict]:
        """사용 중인 공문번호 — 대장과 결재 문서의 합집합(대장 우선). 소유자 접속은 RLS 를 우회하므로 회사 조건을 직접 건다."""
        raw = self.psql(
            "SELECT json_agg(t) FROM ("
            "SELECT letter_no, title, issue_date, source FROM official_letters WHERE tenant_id = app_tenant_id() AND letter_no IS NOT NULL "
            "UNION ALL "
            "SELECT d.doc_no, d.title, NULL, 'approval' FROM approval_docs d WHERE d.tenant_id = app_tenant_id() AND d.doc_no LIKE '%-대외-%' "
            "AND NOT EXISTS (SELECT 1 FROM official_letters l WHERE l.tenant_id = d.tenant_id AND l.letter_no = d.doc_no)) t;"
        )
        return {r["letter_no"]: r for r in (json.loads(raw) if raw else None) or []}

    def upload(self, path: Path, prefix: str) -> dict:
        name = sanitize_segment(path.name)
        key = f"{prefix}/{name}"
        self.s3.upload_file(
            str(path), self.bucket, key,
            ExtraArgs={"ContentType": self.CONTENT_TYPES.get(path.suffix.lower(), "application/octet-stream"), "CacheControl": "private, max-age=86400"},
        )
        size = self.s3.head_object(Bucket=self.bucket, Key=key)["ContentLength"]
        if size != path.stat().st_size:
            raise RuntimeError(f"S3 크기 불일치: {name} ({size} / {path.stat().st_size})")
        return {"name": name, "key": key}

    def insert(self, meta: dict, keys: dict, attach_keys: list[dict]) -> bool:
        """대장 행·채번 시퀀스·반납 풀·감사 로그를 한 트랜잭션으로 반영한다. 번호가 이미 있으면 False."""
        q = sql_literal
        now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        letter_id = "ltr-" + uuid.uuid4().hex[:14]
        year, seq = re.match(r"^(\d{4})-대외-(\d+)$", meta["letterNo"]).groups()
        after = json.dumps({"letterNo": meta["letterNo"], "title": meta["title"], "issueDate": meta.get("issueDate")}, ensure_ascii=False)
        out = self.psql(
            "BEGIN;\n"
            "WITH ins AS (INSERT INTO official_letters (letter_id, doc_id, source, letter_no, year, title, letter_kind, "
            "recipients, cc_refs, drafter_name, issue_date, pdf_key, hwp_key, hwpx_key, attach_keys, send_status, created_at, updated_at) "
            f"SELECT {q(letter_id)}, NULL, 'imported', {q(meta['letterNo'])}, {q(year)}, {q(meta['title'])}, {q(meta.get('letterKind') or 'general')}, "
            f"{q(json.dumps(meta.get('recipients') or [], ensure_ascii=False))}::jsonb, "
            f"{q(json.dumps(meta.get('ccRefs') or [], ensure_ascii=False))}::jsonb, "
            f"{q(meta.get('drafterName'))}, {q(meta.get('issueDate'))}, {q(keys['pdf'])}, {q(keys['hwp'])}, {q(keys['hwpx'])}, "
            f"{q(json.dumps(attach_keys, ensure_ascii=False))}::jsonb, 'archived', {q(now)}, {q(now)} "
            f"WHERE NOT EXISTS (SELECT 1 FROM approval_docs WHERE tenant_id = app_tenant_id() AND doc_no = {q(meta['letterNo'])}) "
            "ON CONFLICT (tenant_id, letter_no) DO NOTHING RETURNING letter_id), "
            "seq AS (INSERT INTO doc_no_sequences (rule_key, year, last_seq) "
            f"SELECT '대외', {q(year)}, {int(seq)} FROM ins "
            "ON CONFLICT (tenant_id, rule_key, year) DO UPDATE SET last_seq = GREATEST(doc_no_sequences.last_seq, EXCLUDED.last_seq)), "
            f"pool AS (DELETE FROM doc_no_pool WHERE tenant_id = app_tenant_id() AND rule_key = '대외' AND year = {q(year)} AND seq = {int(seq)} AND EXISTS (SELECT 1 FROM ins)), "
            "aud AS (INSERT INTO audit_log (actor_user_id, action, target_table, target_id, before_json, after_json, created_at) "
            f"SELECT NULL, 'letter_import', 'official_letters', letter_id, NULL, {q(after)}::jsonb, {q(now)} FROM ins) "
            "SELECT letter_id FROM ins;\nCOMMIT;\n"
        )
        return letter_id in out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", default=None, help="API 모드: 예 https://koensain.app")
    ap.add_argument("--cookie", default=None, help="API 모드: 로그인 세션 쿠키(approval.manage 권한)")
    ap.add_argument("--direct", action="store_true", help="direct 모드: S3+DB 직접 적재(세션 불필요)")
    ap.add_argument("--bucket", default="mcm-ieps-staging-data", help="direct 모드 S3 버킷")
    ap.add_argument("--pg-conn", default="host=localhost port=15432 sslmode=require", help="direct 모드 psql 접속 문자열(PGUSER·PGPASSWORD·PGDATABASE 는 env)")
    ap.add_argument("--tenant", default="kesi", help="direct 모드 app.tenant_id")
    ap.add_argument("--group", default="kesi-group", help="direct 모드 app.group_id")
    ap.add_argument("--only", action="append", default=[], metavar="공문번호", help="이 번호만 처리(반복 가능)")
    ap.add_argument("--attach", action="append", default=[], metavar="공문번호=경로", help="폴더 밖에 있는 붙임 추가(반복 가능)")
    ap.add_argument("--year", default=None, help="특정 연도 폴더만(예: 2026)")
    ap.add_argument("--dry-run", action="store_true", help="업로드 없이 파싱 결과만 출력")
    ap.add_argument("--max-attach-mb", type=float, default=50.0, help="첨부 1건 용량 상한(초과 시 제외, 기본 50MB)")
    ap.add_argument("--set-no", action="append", default=[], metavar="폴더제목 일부=공문번호", help="폴더 번호가 잘못된 공문의 번호를 지정(반복 가능)")
    ap.add_argument("--exclude-file", action="append", default=[], metavar="경로", help="다른 공문의 파일이 섞였을 때 그 파일을 제외(반복 가능)")
    args = ap.parse_args()

    if not SOURCE_ROOT.exists():
        print(f"소스 경로가 없습니다: {SOURCE_ROOT}")
        sys.exit(1)
    if not args.dry_run and not args.direct and not (args.base_url and args.cookie):
        print("API 모드는 --base-url·--cookie 가 필요합니다(또는 --direct / --dry-run).")
        sys.exit(1)

    sink = DirectSink(args.bucket, args.pg_conn, args.tenant, args.group) if args.direct else None
    session = None
    if not args.direct and not args.dry_run:
        session = requests.Session()
        session.headers["Cookie"] = args.cookie

    excluded = {Path(p) for p in args.exclude_file}
    units = list(iter_letters(SOURCE_ROOT, args.year, excluded))
    for spec in args.set_no:
        part, _, no = spec.rpartition("=")
        targets = [u for u in units if part and part in u["title"]]
        if len(targets) != 1 or not re.fullmatch(r"\d{4}-대외-\d{5}", no):
            print(f"--set-no 대상이 올바르지 않습니다: {spec}")
            sys.exit(1)
        targets[0]["no"] = no
    for spec in args.attach:
        no, _, raw = spec.partition("=")
        targets = [u for u in units if u["no"] == no]
        if len(targets) != 1 or not Path(raw).is_file():
            print(f"--attach 대상이 올바르지 않습니다: {spec}")
            sys.exit(1)
        targets[0]["attach"].append(Path(raw))
    for u in units:
        src = u["hwp"] or u["hwpx"]
        u["meta"] = parse_letter_meta(src) if src else {"letterKind": "general", "recipients": [], "ccRefs": [], "issueDate": None, "drafterName": None}
    classify(units, sink.ledger() if sink else None)

    labels = {"registered": "이미 등록", "new": "신규", "review": "확인 필요"}
    print("구분 | " + " | ".join(labels.values()) + " | 합계")
    for where in dict.fromkeys(u["where"] for u in units):
        c = Counter(u["status"] for u in units if u["where"] == where)
        print(f"{where} | " + " | ".join(str(c[k]) for k in labels) + f" | {sum(c.values())}")
    for u in units:
        if u.get("movedTo"):
            print(f"다른 번호로 등록됨 [{u['no']} → {u['movedTo']}] {u['title']} ({u['where']})")
        if u["status"] == "review":
            print(f"확인 필요 [{u['no']}] {u['title']} ({u['where']})\n    - " + "\n    - ".join(u["issues"]))

    total = ok = skipped = failed = 0
    for u in units:
        if u["status"] != "new" or (args.only and u["no"] not in args.only):
            continue
        letter_no, title, hwp, hwpx, pdf, attach, meta = (u[k] for k in ("no", "title", "hwp", "hwpx", "pdf", "attach", "meta"))
        total += 1
        print(f"[{letter_no}] {title}")
        meta.update({"letterNo": letter_no, "title": title})
        print(f"    수신 {len(meta['recipients'])} · 참조 {len(meta['ccRefs'])} · 시행 {meta['issueDate']} · 담당 {meta['drafterName']} · {meta['letterKind']} · 첨부 {len(attach)}")
        if u["nested"]:
            print(f"    ! 하위 폴더 파일 {u['nested']}개는 올리지 않습니다")
        if args.dry_run:
            print(json.dumps({"recipients": meta["recipients"], "ccRefs": meta["ccRefs"], "files": [f.name for f in (hwp, hwpx, pdf, *attach) if f]}, ensure_ascii=False, indent=2))
            continue

        if sink:
            # direct 모드 — S3 업로드 후 DB 등록. 신규로 분류된 번호만 오므로 등록된 공문의 파일을 덮어쓰지 않는다.
            try:
                prefix = f"letters/{letter_no[:4]}/{sanitize_segment(letter_no)}"
                keep = [a for a in attach if a.stat().st_size <= args.max_attach_mb * 1024 * 1024]
                for a in attach:
                    if a not in keep:
                        print(f"    ! 첨부 용량 초과 제외: {a.name}")
                names = Counter(sanitize_segment(f.name) for f in (hwp, hwpx, pdf, *keep) if f)
                if max(names.values()) > 1:
                    raise RuntimeError("파일명이 겹쳐 S3 키가 충돌합니다: " + ", ".join(n for n, c in names.items() if c > 1))
                keys = {slot: sink.upload(f, prefix)["key"] if f else None for slot, f in (("hwp", hwp), ("hwpx", hwpx), ("pdf", pdf))}
                attach_ups = [sink.upload(a, prefix) for a in keep]
                if sink.insert(meta, keys, attach_ups):
                    ok += 1
                    print(f"    → 등록 완료 (첨부 {len(attach_ups)}건)")
                else:
                    skipped += 1
                    print("    → 스킵(번호가 이미 사용 중)")
            except Exception as e:  # noqa: BLE001
                failed += 1
                print(f"    ✗ 실패: {e}")
            continue

        files = []
        opened = []
        try:
            if hwp:
                fh = open(hwp, "rb")
                opened.append(fh)
                files.append(("hwp", (hwp.name, fh, "application/x-hwp")))
            if hwpx:
                fh = open(hwpx, "rb")
                opened.append(fh)
                files.append(("hwpx", (hwpx.name, fh, "application/vnd.hancom.hwpx")))
            if pdf:
                fh = open(pdf, "rb")
                opened.append(fh)
                files.append(("pdf", (pdf.name, fh, "application/pdf")))
            for a in attach:
                if a.stat().st_size > args.max_attach_mb * 1024 * 1024:
                    print(f"    ! 첨부 용량 초과 제외: {a.name}")
                    continue
                fh = open(a, "rb")
                opened.append(fh)
                files.append(("attach", (a.name, fh, "application/octet-stream")))
            res = session.post(
                args.base_url.rstrip("/") + "/api/letters/import",
                data={"meta": json.dumps(meta, ensure_ascii=False)},
                files=files,
                timeout=300,
            )
            body = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
            if res.status_code == 200 and body.get("skipped"):
                skipped += 1
                print("    → 스킵(이미 등록됨)")
            elif res.status_code == 200:
                ok += 1
                print(f"    → 등록 완료 (첨부 {body.get('files', {}).get('attachCount', 0)}건)")
            else:
                failed += 1
                print(f"    ✗ 실패 {res.status_code}: {body.get('error') or res.text[:200]}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            print(f"    ✗ 예외: {e}")
        finally:
            for fh in opened:
                fh.close()

    print(f"\n완료 — 대상 {total} · 등록 {ok} · 스킵 {skipped} · 실패 {failed}")
    if not args.dry_run:
        print("수신처 메일주소는 원본에 없으므로 앱 '양식별 문서 조회 > 발송공문' 탭의 수신처 편집에서 보완하세요.")


if __name__ == "__main__":
    main()
