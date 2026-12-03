-- 382: 캘린더 '선택' 인원 단일화(2026-12-03 사용자 요청) — 홈 캘린더 위젯과 일정 메뉴가 같은 선택을 쓴다.
-- 이전: 홈 위젯 = home_layouts.calendar_refs(개인 최대 10명), 일정 메뉴·모바일 앱 = calendar_prefs.refs(조건, 무제한).
-- 이후: 모두 calendar_prefs.refs 하나를 읽고 쓴다(앱 코드). 이 파일은 홈에 따로 지정해 둔 인원을 calendar_prefs 로 옮긴다.
--   · 일정 메뉴 설정이 없는 사용자 → 홈 인원으로 새 행(태그는 기본값 self·dept).
--   · 둘 다 있는 사용자 → 일정 메뉴 인원 뒤에 홈 인원을 이어 붙인다(중복 제외, 기존 순서 유지). 부서·전사 일괄·숨김은 그대로.
-- 개인 상한 12명은 앱이 새로 저장할 때만 적용한다 — 여기서 자르지 않는다(합쳐서 넘는 사용자는 화면이 줄이라고 안내).
-- home_layouts.calendar_refs 열은 지우지 않는다(되돌릴 근거로 남김, 앱은 더 읽지 않는다).
-- 멱등: 다시 실행해도 이미 있는 인원은 중복으로 붙지 않는다. 외래키 없음.

INSERT INTO calendar_prefs (user_id, tags, refs, updated_at)
SELECT h.user_id,
       '["self","dept"]'::jsonb,
       jsonb_build_object('employeeIds', h.calendar_refs, 'deptIds', '[]'::jsonb, 'all', false),
       to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  FROM home_layouts h
 WHERE jsonb_typeof(h.calendar_refs) = 'array'
   AND jsonb_array_length(h.calendar_refs) > 0
ON CONFLICT (user_id) DO UPDATE
   SET refs = jsonb_set(
         CASE WHEN jsonb_typeof(calendar_prefs.refs) = 'object' THEN calendar_prefs.refs
              ELSE '{"employeeIds":[],"deptIds":[],"all":false}'::jsonb END,
         '{employeeIds}',
         (SELECT COALESCE(jsonb_agg(to_jsonb(u.id) ORDER BY u.ord), '[]'::jsonb)
            FROM (SELECT x.id, min(x.ord) AS ord
                    FROM (SELECT e.id, e.ord
                            FROM jsonb_array_elements_text(
                                   CASE WHEN jsonb_typeof(calendar_prefs.refs->'employeeIds') = 'array'
                                        THEN calendar_prefs.refs->'employeeIds' ELSE '[]'::jsonb END
                                 ) WITH ORDINALITY AS e(id, ord)
                          UNION ALL
                          SELECT e.id, e.ord + 100000
                            FROM jsonb_array_elements_text(EXCLUDED.refs->'employeeIds') WITH ORDINALITY AS e(id, ord)
                         ) x
                   WHERE btrim(x.id) <> ''
                   GROUP BY x.id) u),
         true),
       updated_at = EXCLUDED.updated_at
 WHERE NOT (COALESCE(calendar_prefs.refs->'employeeIds', '[]'::jsonb) @> (EXCLUDED.refs->'employeeIds'));

COMMENT ON COLUMN home_layouts.calendar_refs IS '(382 이후 미사용) 홈 캘린더 참조 인원 — calendar_prefs.refs 로 병합됨';
