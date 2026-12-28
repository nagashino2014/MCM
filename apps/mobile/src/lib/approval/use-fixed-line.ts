import { useEffect, useMemo, useRef, useState } from 'react';

import { apiJson } from '@/lib/api';
import type { LineStep } from '@/lib/approval/form-types';

/**
 * 고정 결재선(335) — 양식마다 정해진 결재선을 서버가 풀어 준다. 휴가 종류별 예외(401)도 서버가 판정한다.
 * 웹 `components/approval/FixedLineList.tsx` 의 useFixedLine 대응. 규칙은 앱에 복사하지 않는다 —
 * 저장·상신 때 서버가 같은 규칙으로 다시 정하므로 앱은 보여 주기만 한다.
 */
export interface FixedLine {
  enforced: true;
  ok: boolean;
  steps: { userId: string; name: string; position: string | null; role: string }[];
  errors?: string[];
  enforceField?: string | null;
  /** 값이 바뀌면 다시 물어야 하는 문서 항목 — 옛 서버는 주지 않는다. */
  watchFields?: string[];
  leaveTypeLabel?: string | null;
}

export const FIXED_ROLE_LABELS: Record<string, string> = {
  dept_head: '부서장',
  exec: '임원',
  ceo: '대표이사',
  manager: '관리자',
  extra: '추가 결재',
};

const keyOf = (formId: string | null, fields: string[], values: Record<string, unknown>) =>
  [formId ?? '', ...fields.map((f) => String(values[f] ?? ''))].join('\u0001');

/** fixed=null 은 자유 지정 양식이거나 아직 모름(조회 실패 포함) — 종전 결재선 입력을 그대로 쓴다. */
export function useFixedLine(formId: string | null, values: Record<string, unknown>) {
  const [answer, setAnswer] = useState<{ formId: string; line: FixedLine | null } | null>(null);
  const [fields, setFields] = useState<string[]>([]);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const requestKey = keyOf(formId, fields, values);

  useEffect(() => {
    if (!formId) return;
    let cancelled = false;
    const asked = valuesRef.current;
    apiJson<FixedLine | { enforced: false }>('/api/approval/fixed-line', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ formId, fieldValues: asked }),
    })
      .then((d) => {
        if (cancelled) return;
        if (!d.enforced) {
          setAnswer({ formId, line: null });
          setSettledKey(requestKey);
          return;
        }
        const watch = d.watchFields ?? (d.enforceField ? [d.enforceField] : []);
        setAnswer({ formId, line: d });
        setFields(watch);
        setSettledKey(keyOf(formId, watch, asked));
      })
      .catch(() => {
        // 실패하면 이전 결재선을 두고 상신을 연다 — 다르면 서버가 정해진 결재선을 알려 주며 거부한다.
        if (!cancelled) setSettledKey(requestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [formId, requestKey]);

  const fixed = answer && answer.formId === formId ? answer.line : null;
  const fixedSteps = useMemo<LineStep[]>(
    () =>
      (fixed?.ok ? fixed.steps : []).map((s) => ({
        stepType: 'approve',
        assigneeUserId: s.userId,
        assigneeName: s.name,
        assigneePosition: s.position,
      })),
    [fixed]
  );
  return { fixed, fixedSteps, pending: !!fixed && settledKey !== requestKey };
}
