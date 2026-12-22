// 공문 검색어 해석(2026-12-22 사용자 요청) — 발송공문 목록과 '공문 불러오기'가 함께 쓴다.
// 띄어 쓴 단어를 모두 포함하는 공문을 찾는다. 종전에는 입력한 글자가 제목에 그대로 이어져 있어야 해서
// "발전소 기성금" 으로 "○○발전소 … 2차 기성고 청구" 를 찾지 못했다.

const MAX_WORDS = 8;

/** 같은 뜻으로 섞어 쓰는 말 — 어느 쪽으로 적어도 함께 찾는다 */
const SYNONYMS: string[][] = [["기성금", "기성고"]];

/** 검색어 → 단어별 후보(동의어 포함) 목록 */
export function letterSearchWords(q: string | null | undefined): string[][] {
  const words = (q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  return words.map((w) => {
    const variants = new Set([w]);
    for (const group of SYNONYMS) {
      const hit = group.find((s) => w.includes(s));
      if (hit) for (const s of group) variants.add(w.replace(hit, s));
    }
    return [...variants];
  });
}

/**
 * 제목·공문번호·기안자·수신처·참조 검색 조건. 값은 args 에 덧붙이고, 단어마다 조건 하나를 돌려준다(AND 로 묶는다).
 * alias 는 official_letters 의 별칭(없으면 빈 문자열).
 */
export function letterSearchConds(q: string | null | undefined, args: unknown[], alias = ""): string[] {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  const text = `concat_ws(' ', ${col("title")}, ${col("letter_no")}, ${col("drafter_name")}, ${col("recipients")}::text, ${col("cc_refs")}::text)`;
  return letterSearchWords(q).map((variants) => {
    args.push(variants.map((v) => `%${v.replace(/[\\%_]/g, "\\$&")}%`));
    return `${text} ILIKE ANY($${args.length}::text[])`;
  });
}
