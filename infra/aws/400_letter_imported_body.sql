-- 400: 과거 이관 공문의 본문·붙임 (2026-12-22 사용자 요청)
-- 이관 공문(source='imported')은 hwp·pdf 파일뿐이라 '공문 불러오기'가 제목·수신처·참조만 옮길 수 있었다.
-- 한글 원본의 본문을 공문 편집기(MailEditor) HTML 로 바꿔 담는다(scripts/import_letter_bodies.py).
-- 앱에서 만든 공문(source='system')의 본문은 종전대로 approval_docs.field_values 에 있고 이 열은 비워 둔다.
-- 선행: 135(official_letters), 390(RLS — 기존 정책이 새 열에도 적용된다).
-- ADT·intel 배치가 쓰는 표와 무관하다. 기본값 없는 열 추가라 표를 다시 쓰지 않는다.

SET lock_timeout = '5s';

ALTER TABLE official_letters
  ADD COLUMN IF NOT EXISTS body_html text,
  ADD COLUMN IF NOT EXISTS attach_items jsonb,   -- 붙임 목록 ["대금청구서 1부", …]
  ADD COLUMN IF NOT EXISTS body_check text
    CONSTRAINT official_letters_body_check CHECK (body_check IN ('pdf', 'none'));

COMMENT ON COLUMN official_letters.body_html IS '이관 공문 본문(공문 편집기 HTML). 앱에서 만든 공문은 NULL';
COMMENT ON COLUMN official_letters.attach_items IS '이관 공문 붙임 목록(문자열 배열)';
COMMENT ON COLUMN official_letters.body_check IS 'pdf=발송 PDF 글자와 대조해 같음, none=대조하지 못함';

RESET lock_timeout;
