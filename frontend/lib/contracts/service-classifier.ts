/**
 * 계약명 → 용역분류·용역세분류 자동 판정(2026-12-09).
 *
 * 규칙을 코드에 적지 않는다 — 이미 등록된 계약의 계약명과 분류를 표본으로 삼아 낱말 빈도로 고른다
 * (나이브 베이즈). 계약이 쌓이거나 분류가 바뀌면 판정도 따라 바뀐다.
 *
 * 2026-12-09 등록 계약 1,266건을 하나씩 빼고 맞혀 본 결과: 용역분류 98%대, 세분류 85%대.
 * 세분류가 틀리는 곳은 주로 같은 이름이 해마다 다른 세분류로 등록된 계약이다(예: '변경신고서 및 연간점검 보고서').
 *
 * 순수 함수만 둔다(DB·네트워크 없음) — 표본은 부르는 쪽이 읽어 넘긴다.
 */

export interface ServiceSample {
  title: string;
  serviceType: string;
  serviceSubtype: string;
}

export interface ServiceSuggestion {
  serviceType: string;
  /** 세분류를 고르지 못했으면 "". */
  serviceSubtype: string;
  /** 2위와 차이가 충분해 그대로 믿을 만한지. false 면 화면이 확인을 권한다. */
  typeConfident: boolean;
  subtypeConfident: boolean;
  /** 같은 분류로 등록된 계약 중 이름이 가장 비슷한 것 — 판정 근거로 보여 준다. */
  similarTitle: string;
}

/** 분류를 가르지 못하는 흔한 낱말. */
const STOP_WORDS = new Set(["용역", "등", "및", "위한", "관한", "기술", "작성", "대행", "추진", "컨설팅", "계약", "외", "에"]);
/** 두 건 이상의 계약에 나온 낱말만 쓴다 — 한 번만 나온 상호·사업장 이름이 분류를 끌고 가지 않게 한다. */
const MIN_DOCUMENT_FREQUENCY = 2;
const SMOOTHING = 0.1;
/** 1위와 2위의 로그 점수 차이가 이 값 이상이면 확신. */
const CONFIDENT_MARGIN = 3;

function words(title: string): string[] {
  return String(title ?? "")
    .replace(/\([^)]*\)/g, " ") // (2026년)·(2차) 같은 괄호 꼬리
    .replace(/[0-9]+(년도?|차|단계|공장|호기)?/g, " ")
    .replace(/[^가-힣A-Za-z&]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w));
}

/** 낱말 + 이웃한 두 낱말(mode "wb") 또는 낱말 + 글자 두 개씩(mode "wc"). */
function features(title: string, mode: "wb" | "wc"): string[] {
  const w = words(title);
  const out = new Set<string>(w);
  if (mode === "wb") {
    for (let i = 0; i + 1 < w.length; i++) out.add(w[i] + "_" + w[i + 1]);
  } else {
    const joined = w.join("");
    for (let i = 0; i + 1 < joined.length; i++) out.add("#" + joined.slice(i, i + 2));
  }
  return [...out];
}

interface Model {
  classes: string[];
  prior: Map<string, number>;
  counts: Map<string, Map<string, number>>;
  totals: Map<string, number>;
  vocabulary: Set<string>;
  total: number;
}

function train(rows: { feats: string[]; cls: string }[]): Model {
  const df = new Map<string, number>();
  for (const r of rows) for (const f of r.feats) df.set(f, (df.get(f) ?? 0) + 1);
  const vocabulary = new Set([...df].filter(([, n]) => n >= MIN_DOCUMENT_FREQUENCY).map(([f]) => f));
  const prior = new Map<string, number>();
  const counts = new Map<string, Map<string, number>>();
  const totals = new Map<string, number>();
  for (const r of rows) {
    prior.set(r.cls, (prior.get(r.cls) ?? 0) + 1);
    const c = counts.get(r.cls) ?? new Map<string, number>();
    counts.set(r.cls, c);
    for (const f of r.feats) {
      if (!vocabulary.has(f)) continue;
      c.set(f, (c.get(f) ?? 0) + 1);
      totals.set(r.cls, (totals.get(r.cls) ?? 0) + 1);
    }
  }
  return { classes: [...prior.keys()], prior, counts, totals, vocabulary, total: rows.length };
}

/** 점수 높은 순. 아는 낱말이 하나도 없으면 빈 배열(판정하지 않는다). */
function rank(model: Model, feats: string[]): { cls: string; score: number }[] {
  const known = feats.filter((f) => model.vocabulary.has(f));
  if (!known.length || !model.classes.length) return [];
  const v = model.vocabulary.size;
  return model.classes
    .map((cls) => {
      let score = Math.log((model.prior.get(cls) ?? 0) / model.total);
      const counts = model.counts.get(cls);
      const total = model.totals.get(cls) ?? 0;
      for (const f of known) score += Math.log(((counts?.get(f) ?? 0) + SMOOTHING) / (total + SMOOTHING * v));
      return { cls, score };
    })
    .sort((a, b) => b.score - a.score);
}

function confident(ranked: { score: number }[]): boolean {
  return ranked.length === 1 || (ranked.length > 1 && ranked[0].score - ranked[1].score >= CONFIDENT_MARGIN);
}

export interface ServiceClassifier {
  classify(title: string): ServiceSuggestion | null;
}

/** 등록 계약 표본으로 판정기를 만든다. 분류가 비어 있는 표본은 버린다. */
export function buildServiceClassifier(samples: ServiceSample[]): ServiceClassifier {
  const usable = samples
    .map((s) => ({ title: String(s.title ?? "").trim(), serviceType: String(s.serviceType ?? "").trim(), serviceSubtype: String(s.serviceSubtype ?? "").trim() }))
    .filter((s) => s.title && s.serviceType);
  const typeModel = train(usable.map((s) => ({ feats: features(s.title, "wc"), cls: s.serviceType })));
  const subtypeModels = new Map<string, Model>();
  for (const type of typeModel.classes) {
    const rows = usable.filter((s) => s.serviceType === type && s.serviceSubtype);
    if (rows.length) subtypeModels.set(type, train(rows.map((s) => ({ feats: features(s.title, "wb"), cls: s.serviceSubtype }))));
  }

  function similar(title: string, type: string, subtype: string): string {
    const mine = new Set(words(title));
    if (!mine.size) return "";
    let best = "";
    let bestScore = 0;
    for (const s of usable) {
      if (s.serviceType !== type || (subtype && s.serviceSubtype !== subtype)) continue;
      const theirs = new Set(words(s.title));
      let shared = 0;
      for (const w of theirs) if (mine.has(w)) shared++;
      const score = shared / (mine.size + theirs.size - shared);
      if (score > bestScore) {
        bestScore = score;
        best = s.title;
      }
    }
    return best;
  }

  return {
    classify(title: string): ServiceSuggestion | null {
      const typeRank = rank(typeModel, features(title, "wc"));
      if (!typeRank.length) return null;
      const serviceType = typeRank[0].cls;
      const subtypeModel = subtypeModels.get(serviceType);
      const subtypeRank = subtypeModel ? rank(subtypeModel, features(title, "wb")) : [];
      const serviceSubtype = subtypeRank[0]?.cls ?? "";
      return {
        serviceType,
        serviceSubtype,
        typeConfident: confident(typeRank),
        subtypeConfident: Boolean(serviceSubtype) && confident(subtypeRank),
        similarTitle: similar(title, serviceType, serviceSubtype),
      };
    },
  };
}
