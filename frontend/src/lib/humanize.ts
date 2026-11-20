// 화면에 내부 용어(z>3, last_week, electricity …)가 그대로 보이지 않게, 그리고 저장할 질문에 대상·기간을 붙이는 도우미.
import type { AskResponse, BuildingMeta } from './types';
import { getProfile } from './terms';

const WORDS: [RegExp, string][] = [
  [/최대\s*z\s*(?:값)?\s*(-?\d+(?:\.\d+)?)/gi, '최대 표준점수 $1'],
  [/z\s*값/gi, '표준점수'],
  [/\(?\s*기준\s*z\s*>\s*3\s*\)?/gi, '(이상 기준: 표준점수 3 초과)'],
  [/z\s*>\s*3/gi, '이상 기준(표준점수 3 초과)'],
  [/residual_z/gi, '표준점수'],
  [/\blast_week\b/g, '지난주'], [/\bthis_week\b/g, '이번 주'], [/\blast_month\b/g, '지난달'], [/\bthis_month\b/g, '이번 달'],
  [/\blast_30d\b/g, '최근 30일'], [/\blast_7d\b/g, '최근 7일'], [/\bthis_year\b/g, '올해'],
  [/\belectricity\b/g, '전기'], [/\bchilledwater\b/g, '냉수'], [/\bhotwater\b/g, '온수'], [/\bsteam\b/g, '증기'],
  [/\bmeter\b/g, '미터'], [/\bvs=previous\b/g, '직전 기간 비교'], [/\(vs=previous\)/g, ''],
];

/** 사용자에게 보이는 문장 다듬기(숫자·의미는 바꾸지 않는다) */
export function humanize(text: string | null | undefined): string {
  let s = String(text ?? '');
  // 현장 프로필의 미터 이름(물 water → 물 등) 먼저
  for (const [k, m] of Object.entries(getProfile().meters)) if (/^[a-z_]+$/.test(k)) s = s.replace(new RegExp(`\\b${k}\\b`, 'g'), m.label);
  for (const [re, to] of WORDS) s = s.replace(re, to);
  return s.replace(/\s{2,}/g, ' ').replace(/\(\s*\)/g, '').trim();
}

const RANGE = /(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/;

/** "YYYY-MM-DD ~ YYYY-MM-DD" → 한 달 전체면 "5월", 아니면 "2026-10-19~2026-10-25"(백엔드가 그대로 해석) */
function periodPhrase(a: string, b: string): string {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  if (y1 === y2 && m1 === m2 && d1 === 1 && d2 === new Date(y2, m2, 0).getDate()) return `${m1}월`;
  return `${a}~${b}`;
}

/** 응답이 실제로 본 대상 건물 이름과 기간 (trace의 understand 요약 → 위젯 제목·KPI 순) */
export function scopeOf(res: AskResponse, buildings: BuildingMeta[] = []): { name: string | null; period: string | null } {
  const u = res.trace?.find((t) => t.step === 'understand')?.output_summary || '';
  const code = u.match(/building=([\w-]+)/)?.[1];
  const b = code ? buildings.find((x) => String(x.building_code ?? x.building_id) === code) : undefined;
  let name: string | null = b?.name ?? null;
  if (!name) {
    const kpi = res.widgets?.find((w) => w.type === 'kpi');
    const t = kpi?.title?.split(/\s+vs\s+|\s*\(/)[0]?.trim();
    if (t && t.length <= 30 && !/요약|캠퍼스|이상|순위/.test(t)) name = t.replace(/\s*(전기|증기|냉수|온수|가스)$/, '');
  }
  const texts = [
    ...(res.widgets || []).flatMap((w) => [w.title, ...((w.data || []).slice(0, 2).map((d) => String(d.sub ?? '')))]),
    res.answer || '',
  ];
  let period: string | null = null;
  for (const t of texts) {
    const m = String(t ?? '').match(RANGE);
    if (m) { period = periodPhrase(m[1], m[2]); break; }
  }
  if (!period) {
    const s = u.match(/"start":\s*"(\d{4}-\d{2}-\d{2})"/)?.[1];
    const e = u.match(/"end":\s*"(\d{4}-\d{2}-\d{2})"/)?.[1];
    if (s && e) period = periodPhrase(s, e);
  }
  return { name, period };
}

const HAS_PERIOD = /\d{1,2}월|\d{4}-\d{2}-\d{2}|지난\s*주|이번\s*주|지난\s*달|이번\s*달|최근\s*\d+일|올해|어제|오늘/;

/** 저장할 문장: 대상·기간이 질문에 없으면 붙인다(다시 열 때 이력이 없어도 같은 대상·기간으로 조사되게) */
export function scopedQuestion(question: string, res: AskResponse, buildings: BuildingMeta[] = []): { q: string; label: string } {
  const { name, period } = scopeOf(res, buildings);
  let q = question.trim();
  const hasName = !!name && q.includes(name);
  const hasPeriod = HAS_PERIOD.test(q);
  if (name && !hasName) q = `${name}${period && !hasPeriod ? ` ${period}` : ''} ${q}`;
  else if (name && hasName && period && !hasPeriod) q = q.replace(name, `${name} ${period}`);
  const label = [name, period].filter(Boolean).join(' · ') || question.slice(0, 24);
  return { q, label };
}

/** 저장할 가치가 없는 응답(안내·차단) */
export const notSavable = (res: AskResponse) => !!res.blocked || res.intent === 'chat' || !(res.widgets || []).length;
