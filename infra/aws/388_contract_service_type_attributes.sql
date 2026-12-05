-- 388: 멀티 테넌트 MT-3 — 계약 용역 대분류의 이름에 묶인 코드 매핑을 분류 행의 속성으로 옮긴다(§6-1).
--   계획: docs/multi-tenant-ecocnm-blueprint.md §6-1 · 분류 표: 348(contract_service_types), 회사 범위 키: 385·386.
--
-- 배경: 견적번호 종류(lib/quote/types.ts·lib/approval/docs.ts)와 할 일 자동 업무 유형(lib/todo/work-types.ts)이
--   대분류 "이름 → 상수표"로 정해졌다. 표에 없는 이름은 '기타' 순번·'etc' 유형으로 떨어진다. 회사마다 분류가 다르면
--   (에코씨앤엠은 '기술진단' 하나) 코드를 고치지 않고는 맞는 번호·유형을 줄 수 없다.
--
--   quote_no_label  견적번호 `{연도}-{종류}-{NNNN}`의 종류(채번 rule_key `견적:{종류}`). NULL 이면 기본 귀속 분류의 값.
--   todo_work_type  관련 계약이 이 대분류인 할 일의 자동 하위 작업 유형(todo_work_types.type_key). NULL 이면 기본 귀속 분류의 값.
--   is_fallback     매핑 없는 대분류(이름이 표에 없거나 위 속성이 NULL)가 귀속될 분류 — 회사마다 많아야 1개.
--
-- KESI 5종에는 지금 코드 상수와 같은 값을 넣는다 → 동작 변화 없음. 관리 화면에서 새로 만든 대분류는 속성이 NULL 이라
--   지금처럼 '기타' 쪽(기본 귀속 분류)으로 간다. 에코씨앤엠 값은 MT-5 개설 스크립트가 넣는다('기술진단', is_fallback).
-- 성과급 귀속·영업 발굴 매핑·법인카드 부서 규칙은 에코씨앤엠에서 기능 스위치(384 bonus·intel·finance)로 꺼져 있어
--   이번에 옮기지 않는다 — 켤 때 같은 방식으로 속성을 더한다.
-- 멱등: ADD COLUMN IF NOT EXISTS · 값이 비어 있을 때만 채움 · IF NOT EXISTS 인덱스. 문장마다 자동 커밋, 잠금 대기 5초.
-- 선행: 348(분류 표), 383(회사 열), 386(PK (tenant_id, type_id)). GRANT 없음(265 default privileges).

SET lock_timeout = '5s';

ALTER TABLE contract_service_types ADD COLUMN IF NOT EXISTS quote_no_label text;
ALTER TABLE contract_service_types ADD COLUMN IF NOT EXISTS todo_work_type text;
ALTER TABLE contract_service_types ADD COLUMN IF NOT EXISTS is_fallback boolean NOT NULL DEFAULT false;

-- 회사마다 기본 귀속 분류는 많아야 1개.
CREATE UNIQUE INDEX IF NOT EXISTS contract_service_types_fallback_uq
  ON contract_service_types (tenant_id) WHERE is_fallback;

-- KESI 5종 — lib/quote/types.ts QUOTE_NO_LABEL_BY_SERVICE_TYPE · lib/todo/work-types.ts 기본 매핑과 같은 값.
UPDATE contract_service_types t
   SET quote_no_label = v.quote_no_label
  FROM (VALUES ('integrated-permit', '통합허가'), ('chem', '화관법'), ('haps', 'HAPs'), ('esg', 'ESG'), ('etc', '기타'))
       AS v(type_id, quote_no_label)
 WHERE t.tenant_id = 'kesi' AND t.type_id = v.type_id AND t.quote_no_label IS NULL;

UPDATE contract_service_types t
   SET todo_work_type = v.todo_work_type
  FROM (VALUES ('integrated-permit', 'permit'), ('chem', 'chem'), ('haps', 'haps'), ('esg', 'esg'), ('etc', 'etc'))
       AS v(type_id, todo_work_type)
 WHERE t.tenant_id = 'kesi' AND t.type_id = v.type_id AND t.todo_work_type IS NULL;

UPDATE contract_service_types t
   SET is_fallback = true
 WHERE t.tenant_id = 'kesi' AND t.type_id = 'etc'
   AND NOT EXISTS (SELECT 1 FROM contract_service_types x WHERE x.tenant_id = 'kesi' AND x.is_fallback);

RESET lock_timeout;
