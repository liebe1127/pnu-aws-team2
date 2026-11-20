'use client';
// 디자인 시안 v2 (레퍼런스: 지도 전체 배경 + 어두운 유리 카드 + 라임 강조).
// 배치: 상단(제목·테마) · 제목 + 건물 번호 원 · 왼쪽(건물 분석 / 캠퍼스 — LLM 없이 브리핑·meta 값으로 계산) · 오른쪽(지도 조작 + AI 분석 대화창 — /ask)
// 데이터·API는 첫 화면(/)과 같다. 괜찮으면 첫 화면으로 바꾼다.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import AnswerCard, { type Entry } from '@/components/AnswerCard';
import { fmt } from '@/components/Widget';
import { pctColor } from '@/lib/campus-status';
import * as api from '@/lib/api';
import type { AskResponse, CampusSeries, HistoryItem, MetaResponse } from '@/lib/types';
import { BatteryLogo, IntroSplash } from '@/components/Brand';
import { EU, T, dataKind, meterDef, unitSuffix, useProfile } from '@/lib/terms';
import { DEFAULT_DATASET, useDatasetId, withDatasetHref } from '@/lib/dataset';
import './v2.css';
import Tour, { openTour } from './Tour';

const CampusMapPane = dynamic(() => import('@/components/CampusMapPane'), {
  ssr: false,
  loading: () => <section className="campus-pane bare"><div className="campus-pane-msg" role="status">캠퍼스 지도를 불러오는 중…</div></section>,
});
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

type Row = { building_code?: unknown; name?: unknown; value?: unknown; rel?: unknown; level?: unknown; cluster?: unknown };
type Meta = MetaResponse & { campus_monthly?: { month: string; kwh: number }[] };
type BMeta = { building_code?: string; building_id?: string; name?: string; use?: string; sqm?: number; floors_above?: number | null };
/** 브라우저 음성 인식(Web Speech API, 타입 정의가 없어 필요한 만큼만) */
interface SpeechRec {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null; onend: (() => void) | null;
  start: () => void; stop: () => void;
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (v: number | null) => (v === null ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const codeOf = (b: BMeta) => String(b.building_code ?? b.building_id ?? '');
/** 알림 기준: 예상(예측) 대비 이만큼(%) 이상 더 쓴 건물. 처음 펼침에는 미터마다 많이 쓴 순 ALERT_PER곳(한 미터가 다 차지하지 않게), '외 n곳'으로 전부 */
const ALERT_PP = 15;
const ALERT_PP_REF = 25; // 참고용 미터(가스): 예상 모델 오차가 커서 기준을 높인다
const ALERT_PER = 2; // 종이 오른쪽 묶음 맨 왼쪽이라 펼칠 자리가 좁다(로고까지). 나머지는 "외 N곳"
const md = (s?: string) => (s ? `${s.slice(5, 7)}.${s.slice(8, 10)}` : '');

/** 유리 카드: 머리글 오른쪽 − 버튼으로 최소화(머리글만 남음) */
function Card({ id, head, min, onMin, children }: { id: string; head: React.ReactNode; min: boolean; onMin: (id: string) => void; children: React.ReactNode }) {
  return (
    <section className={`v2-card${min ? ' min' : ''}`} data-card={id}>
      <header>{head}<button className="v2-minbtn" onClick={() => onMin(id)} aria-expanded={!min} aria-label={min ? '펼치기' : '최소화'} title={min ? '펼치기' : '최소화'}>{min ? '+' : '−'}</button></header>
      {!min && children}
    </section>
  );
}

export default function V2Page() {
  const [userId] = useState('u1');
  const prof = useProfile(); // 현장 프로필(용어·단위). 부산대는 지금 문구 그대로
  const isPnu = prof.id === DEFAULT_DATASET;
  const primaryLabel = meterDef(prof.primary_meter ?? 'electricity').label;
  // 브리핑(기본 호출)의 미터 = 현장 기준 미터. 부산대 = 전기
  const baseMeter = isPnu ? 'electricity' : (prof.primary_meter ?? 'electricity');
  const [meta, setMeta] = useState<Meta | null>(null);
  const [brief, setBrief] = useState<AskResponse | null>(null);
  const [chat, setChat] = useState<Entry[]>([]); // AI 분석 대화(오래된 것부터)
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState(false); // 지도 안 IT관 3D 자세히 보기(왼쪽 패널을 숨긴다)
  const [busy, setBusy] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [toast, setToast] = useState<{ text: string; ok?: boolean } | null>(null);
  const hist = useRef<HistoryItem[]>([]);
  const busyRef = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  const say = (text: string, ok = false) => { setToast({ text, ok }); setTimeout(() => setToast(null), ok ? 2500 : 5000); };

  // 테마: 다크(기본) / 라이트(연보라·흰색). 밀어서 바꾸는 스위치, 고른 값은 이 화면에만 저장. 지도 장면 색도 같이 바뀐다(data-theme)
  // 새로고침 깜빡임 방지: 저장된 테마를 읽기 전(ready 전)에는 화면을 숨기고(배경색만), 사이트 공통 저장값('theme')에도 같이 써서
  // 다음 새로고침 때 <head>의 테마 스크립트가 그리기 전에 같은 색을 고르게 한다
  const [mode, setMode] = useState<'dark' | 'light'>('dark');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let t: string | null = null;
    try { t = localStorage.getItem('v2.theme'); } catch { /* 저장 불가 */ }
    setMode(t === 'light' || t === 'dark' ? t : document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const el = document.documentElement;
    if (el.dataset.theme !== mode) { el.dataset.theme = mode; dispatchEvent(new Event('themechange')); }
    try { localStorage.setItem('v2.theme', mode); localStorage.setItem('theme', mode); } catch { /* 저장 불가 */ }
  }, [mode, ready]);
  // 패널 최소화: 카드 id 묶음(헤더만 남김). 이 화면에만 저장
  const [mins, setMins] = useState<string[]>([]);
  useEffect(() => { try { setMins(JSON.parse(localStorage.getItem('v2.min') || '[]')); } catch { /* 저장 불가 */ } }, []);
  const toggleMin = useCallback((id: string) => setMins((m) => {
    const n = m.includes(id) ? m.filter((x) => x !== id) : [...m, id];
    try { localStorage.setItem('v2.min', JSON.stringify(n)); } catch { /* 저장 불가 */ }
    return n;
  }), []);

  // AI 분석 창 크기: 아래는 지도 조작 막대 위에 붙고, 위쪽 손잡이를 끌어 높이를 줄이거나 늘린다(두 번 누르면 원래대로). 최소화 = 머리글만
  const aiMin = mins.includes('ai');
  const chatRef = useRef<HTMLElement>(null);
  const [chatH, setChatH] = useState<number | null>(null);
  const colRef = useRef<HTMLDivElement>(null); // 오른쪽 열 = AI 분석 대화 하나(답의 그래프·수치는 답 아래에 펼침)
  const clampH = (h: number) => {
    const col = colRef.current?.getBoundingClientRect().height ?? ((typeof window === 'undefined' ? 900 : window.innerHeight) - 140);
    return Math.round(Math.max(160, Math.min(h, (col - 10) / 2)));
  };
  const [selId, setSelId] = useState<string | null>(null); // null = 가장 최근 답
  // 분석 경과 초(스피너 옆 'N초')
  const [waitSec, setWaitSec] = useState(0);
  useEffect(() => {
    if (!busy) { setWaitSec(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => setWaitSec(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(id);
  }, [busy]);
  const resEntry = chat.find((e) => e.id === selId) ?? chat[chat.length - 1];
  useEffect(() => { try { const v = Number(localStorage.getItem('v2.chatH')); if (v > 0) setChatH(v); } catch { /* 저장 불가 */ } }, []);
  const saveChatH = (h: number | null) => { setChatH(h); try { if (h) localStorage.setItem('v2.chatH', String(h)); else localStorage.removeItem('v2.chatH'); } catch { /* 저장 불가 */ } };
  const startResize = (e: React.PointerEvent) => {
    const el = chatRef.current;
    if (!el) return;
    e.preventDefault();
    const y0 = e.clientY, h0 = el.getBoundingClientRect().height;
    let last = h0;
    const move = (ev: PointerEvent) => { last = clampH(h0 + (y0 - ev.clientY)); setChatH(last); };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); saveChatH(last); document.body.style.cursor = ''; };
    document.body.style.cursor = 'ns-resize';
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  const dsId = useDatasetId(); // 링크·문구용(정적 HTML과 첫 그림을 맞추고 붙은 뒤 URL 현장으로)
  const [roomFocus, setRoomFocus] = useState<{ room?: string; floor?: number; seq: number } | null>(null);
  // AI 분석(오른쪽 대화창): /ask (배포 = Bedrock). 처리 중이면 새 질문을 받지 않고 알린다.
  // 지도 안 IT관 3D를 열어 둔 동안은 context로 IT관(102)을 보낸다(질문에 건물이 없을 때만 IT관으로 해석, api-contract)
  const runAsk = useCallback(async (q: string) => {
    const question = q.trim();
    if (!question) return;
    if (busyRef.current) { say('이전 질문을 분석하고 있어요. 끝나면 다시 물어 주세요'); return; }
    busyRef.current = true; setBusy(question);
    try {
      const res = await api.ask(question, userId, hist.current, detail ? { building_code: '102' } : undefined);
      setChat((p) => [...p, { id: `${Date.now()}`, question, res }]);
      // 답에 IT관 호실·층이 있으면 답과 동시에 지도가 층·방 3D로 들어가 그 방으로 다가간다
      const fc = res.focus;
      if (fc && (fc.room_id || typeof fc.floor === 'number')) setRoomFocus({ room: fc.room_id ?? undefined, floor: fc.floor ?? undefined, seq: Date.now() });
      setSelId(null);
      if (!res.blocked) hist.current = [...hist.current, { role: 'user' as const, content: question }, { role: 'assistant' as const, content: res.answer }].slice(-6);
    } catch (e) { say(e instanceof Error ? e.message : String(e)); } finally { busyRef.current = false; setBusy(null); }
  }, [userId, detail]);
  // 새 질문·답이 오면 그 메시지의 질문 줄이 대화창 맨 위에 오게(답이 길어도 질문부터 읽힌다)
  useEffect(() => {
    const el = log.current, m = el?.lastElementChild as HTMLElement | null;
    if (el && m) el.scrollTop = m.offsetTop - el.offsetTop;
  }, [chat.length, busy]);
  // 지난 답을 눌러 펼치면(예전 '분석 결과' 패널 자리 대신) 그 답이 대화창 맨 위로 와서 그래프·수치가 바로 보인다
  useEffect(() => {
    if (!selId) return;
    const el = log.current, m = el?.querySelector<HTMLElement>(`[data-msg="${selId}"]`);
    if (el && m) el.scrollTo({ top: m.offsetTop - el.offsetTop, behavior: 'smooth' });
  }, [selId]);

  useEffect(() => {
    api.getMeta().then((m) => setMeta(m as Meta)).catch(() => {});
    api.getBriefing(userId).then(setBrief).catch(() => say('브리핑을 불러오지 못했습니다'));
  }, [userId]);
  // 알림용: 기준 미터(전기) 말고 다른 미터(가스 …) 브리핑도 받아 둔다
  const [otherBriefs, setOtherBriefs] = useState<Record<string, AskResponse>>({});
  useEffect(() => {
    (meta?.meters ?? []).filter((m) => m !== baseMeter).forEach((m) => {
      api.getBriefing(userId, m).then((b) => setOtherBriefs((o) => ({ ...o, [m]: b }))).catch(() => {});
    });
  }, [meta, userId]);

  const rows: Row[] = useMemo(() => (brief?.widgets.find((w) => w.type === 'campus_map')?.data ?? []) as Row[], [brief]);
  const buildings = useMemo(() => (meta?.buildings ?? []) as BMeta[], [meta]);
  const candidates = useMemo(() => {
    const bar = brief?.widgets.find((w) => w.type === 'bar' && w.y === 'excess_kwh');
    return (bar?.data ?? []).slice(0, 3).map((d) => ({ name: String(d.label), code: String(d.code ?? ''), month: String(d.month ?? ''), q: typeof d.q === 'string' ? d.q : '', excess: num(d.excess_kwh) }));
  }, [brief]);
  const dataCodes = useMemo(() => new Set(buildings.map(codeOf).filter(Boolean)), [buildings]);
  // 알림 = 미터별(전기·가스 …) 브리핑 지도에서 캠퍼스 기준선(그 기간 건물 예상 대비 % 중앙값)보다 ALERT_PP%p 이상 더 쓴 건물, 많이 쓴 순.
  // 예상 모델은 달마다 캠퍼스 전체가 같이 틀려서(예: 9월 전기 +21%) 예상 대비 %만 보면 모두가 뜬다
  // 기간은 미터마다 브리핑이 고른 달(campus_map 제목의 기간). 지운 알림(미터:번호)은 이 화면에만 저장
  const alerts = useMemo(() => {
    const briefs: [string, AskResponse | null][] = [[baseMeter, brief], ...Object.entries(otherBriefs)];
    const info = (m: string) => meta?.meters_info?.find((x) => x.key === m);
    return briefs.flatMap(([m, b]) => {
      const w = b?.widgets.find((x) => x.type === 'campus_map');
      if (!w) return [];
      const mon = w.title.match(/\d{4}-(\d{2})-\d{2}\s*~/)?.[1];
      const label = info(m)?.label ?? (m === 'gas' ? '가스' : '전기');
      const ref = info(m)?.reliability === 'reference';
      const relOf = (r: Row) => num(r.rel) ?? num(r.value);
      return (w.data as Row[]).filter((r) => (relOf(r) ?? -Infinity) >= (ref ? ALERT_PP_REF : ALERT_PP)).map((r) => {
        const code = String(r.building_code), v = relOf(r)!, raw = num(r.value);
        const ex = m === baseMeter ? candidates.find((c) => c.code === code)?.excess : null;
        return { key: `${m}:${code}`, meter: m, label, code, name: String(r.name), value: v, ref,
          when: mon ? `${Number(mon)}월` : '', text: `${T().site}보다 +${v.toFixed(1)}%p${raw != null ? ` · 예상 대비 ${pct(raw)}` : ''}${ex != null ? ` (${fmt(ex)} ${EU()})` : ''}` };
      });
    }).sort((a, b) => b.value - a.value);
  }, [brief, otherBriefs, meta, candidates]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  useEffect(() => { try { setDismissed(JSON.parse(localStorage.getItem('v2.dismissed') || '[]')); } catch { /* 저장 불가 */ } }, []);
  const saveDismissed = (d: string[]) => { setDismissed(d); try { localStorage.setItem('v2.dismissed', JSON.stringify(d)); } catch { /* 저장 불가 */ } };
  const live = alerts.filter((a) => !dismissed.includes(a.key));
  const nElec = live.filter((a) => a.meter === baseMeter).length;
  const nGas = live.filter((a) => a.meter === 'gas').length;
  const [allAlerts, setAllAlerts] = useState(false);
  const shown = allAlerts ? live : live.filter((a) => live.filter((x) => x.meter === a.meter).indexOf(a) < ALERT_PER);
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!bellOpen) { setAllAlerts(false); return; }
    const out = (e: PointerEvent) => { if (!bellRef.current?.contains(e.target as Node)) setBellOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setBellOpen(false); };
    addEventListener('pointerdown', out); addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', out); removeEventListener('keydown', esc); };
  }, [bellOpen]);

  // 건물 고르기 = 왼쪽 건물 분석만 바뀐다(LLM 호출 없음). 원인은 대화창에서 묻는다
  const pick = useCallback((name: string) => setPicked(name), []);
  // 지도 밖(알림·화살표)에서 고르면 지도도 그 건물로 옮긴다
  const [focusReq, setFocusReq] = useState<{ code: string; seq: number } | null>(null);
  const goTo = (name: string, code: string, m?: string) => { pick(name); if (m) setMeter(m); setFocusReq({ code, seq: Date.now() }); };
  // 처음엔 1순위 후보 건물을 골라 둔다
  useEffect(() => { if (!picked && candidates[0]) setPicked(candidates[0].name); }, [candidates, picked]);

  // 건물 분석의 미터: 알림을 누르면 그 알림의 미터, 카드 머리의 전기·가스 버튼으로도 바꾼다. 미터마다 브리핑 기간(달)이 다르다
  const [meter, setMeter] = useState('electricity');
  // 현장의 기준 미터(온실 = 난방(온수))로 시작. 부산대는 전기 그대로
  useEffect(() => { if (prof.primary_meter && prof.id !== DEFAULT_DATASET) setMeter(prof.primary_meter); }, [prof.id, prof.primary_meter]);
  const meterInfo = (m: string) => meta?.meters_info?.find((x) => x.key === m);
  const meterLabel = (m: string) => meterInfo(m)?.label ?? (m === 'gas' ? '가스' : '전기');
  const mMap = useMemo(() => (meter === baseMeter ? brief : otherBriefs[meter])?.widgets.find((w) => w.type === 'campus_map'), [meter, brief, otherBriefs, baseMeter]);
  // 방별 데이터는 전기뿐(가스는 건물 단위만): 다른 미터를 보다가 3D 자세히 보기를 열면 알린다
  useEffect(() => { if (detail && meter !== baseMeter) say(`방별 ${meterLabel(meter)} 데이터는 없어 전기로 보여요`, true); }, [detail]); // eslint-disable-line react-hooks/exhaustive-deps
  const briefRows = useMemo(() => (mMap?.data ?? []) as Row[], [mMap]);
  // 주의 = 종 알림과 같은 기준: 캠퍼스 기준선보다 thr%p 이상(참고용 미터는 더 높게). 왼쪽 카드·건물 상태도 이 기준
  const thr = meterInfo(meter)?.reliability === 'reference' ? ALERT_PP_REF : ALERT_PP;
  const isWarn = (r?: Row) => (num(r?.rel) ?? -Infinity) >= thr;
  const briefMonth = mMap?.title.match(/\d{4}-(\d{2})-\d{2}\s*~/)?.[1];
  const briefStart = mMap?.title.match(/(\d{4}-\d{2}-\d{2})\s*~/)?.[1];

  // 시간 막대: 기간(월·주·일)을 끌면 지도 색·건물 분석이 그 기간 값으로 바뀐다. 끄면(i = null) 브리핑 기간
  const [unit, setUnit] = useState<CampusSeries['unit']>('month');
  const [ti, setTi] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [series, setSeries] = useState<Record<string, CampusSeries>>({});
  const sKey = `${meter}:${unit}`;
  const ser = series[sKey];
  useEffect(() => {
    if (series[sKey]) return;
    api.getCampusSeries(meter, unit).then((s) => setSeries((o) => ({ ...o, [sKey]: s }))).catch(() => {});
  }, [sKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const nPer = ser?.periods.length ?? 0;
  // 막대를 안 건드렸을 때 손잡이 = 브리핑 기간이 들어 있는 칸
  const briefIdx = useMemo(() => {
    if (!ser || !briefStart) return nPer - 1;
    const k = ser.periods.findIndex((p) => p.start <= briefStart && briefStart <= p.end);
    return k < 0 ? nPer - 1 : k;
  }, [ser, briefStart, nPer]);
  const cur = ti === null ? briefIdx : Math.min(ti, nPer - 1);
  const changeUnit = (u: CampusSeries['unit']) => {
    // 단위를 바꿔도 같은 날짜 근처를 보게: 지금 칸의 시작일로 새 단위 칸을 찾는다(데이터가 오면 아래 효과가 맞춘다)
    pendingStart.current = ser?.periods[cur]?.start ?? null;
    setUnit(u);
  };
  const pendingStart = useRef<string | null>(null);
  useEffect(() => {
    if (!ser || !pendingStart.current || ti === null) return;
    const d = pendingStart.current; pendingStart.current = null;
    const k = ser.periods.findIndex((p) => p.start <= d && d <= p.end);
    setTi(k < 0 ? 0 : k);
  }, [ser]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!playing || !nPer) return;
    const t = setInterval(() => setTi((v) => { const n = (v ?? briefIdx) + 1; if (n >= nPer) { setPlaying(false); return nPer - 1; } return n; }),
      unit === 'day' ? 160 : unit === 'week' ? 420 : 900);
    return () => clearInterval(t);
  }, [playing, nPer, unit, briefIdx]);
  const nameByCode = useMemo(() => new Map(buildings.map((b) => [codeOf(b), String(b.name)])), [buildings]);
  const tlRows = useMemo(() => {
    if (ti === null || !ser) return null;
    const i = Math.min(ti, ser.periods.length - 1), base = ser.baseline_pct[i] ?? 0;
    return Object.entries(ser.pct).map(([code, a]) => {
      const v = a[i], rel = v == null ? null : Math.round((v - base) * 10) / 10;
      return { building_code: code, name: nameByCode.get(code) ?? code, value: v, rel, level: rel != null && rel >= thr ? 'warn' : 'normal',
        cluster: briefRows.find((r) => String(r.building_code) === code)?.cluster } as Row;
    });
  }, [ti, ser, nameByCode, briefRows, thr]);
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];
  const perLabel = (k: number, long = false) => {
    const p = ser?.periods[k];
    if (!p) return '';
    const [s, e] = [new Date(p.start + 'T00:00'), new Date(p.end + 'T00:00')];
    if (unit === 'month') return `${s.getMonth() + 1}월`;
    if (unit === 'day') return long ? `${s.getMonth() + 1}월 ${s.getDate()}일` : `${s.getMonth() + 1}/${s.getDate()}(${DOW[s.getDay()]})`;
    return long ? `${s.getMonth() + 1}월 ${s.getDate()}일~${e.getMonth() === s.getMonth() ? '' : `${e.getMonth() + 1}월 `}${e.getDate()}일` : `${s.getMonth() + 1}/${s.getDate()}~${e.getMonth() + 1}/${e.getDate()}`;
  };
  const mRows = tlRows ?? briefRows; // 지도 색도 이 값(배열이 매번 바뀌면 지도가 다시 만들어진다)
  const mMonth = tlRows ? null : briefMonth;
  const perText = tlRows ? perLabel(cur) : briefMonth ? `${Number(briefMonth)}월` : '';
  const sel = picked ? mRows.find((r) => String(r.name) === picked) : undefined;
  const selCode = String(sel?.building_code ?? rows.find((r) => String(r.name) === picked)?.building_code ?? candidates.find((c) => c.name === picked)?.code ?? '');
  const selMeta = buildings.find((b) => codeOf(b) === selCode);
  const selCand = meter === baseMeter && !tlRows ? candidates.find((c) => c.code === selCode) : undefined;
  const selPct = num(sel?.value);
  const selRel = num(sel?.rel);
  const total = rows.length || buildings.length;
  const nWarn = mRows.filter(isWarn).length;
  const normal = mRows.filter((r) => num(r.rel) !== null).length - nWarn;
  const monthly = meta?.campus_monthly ?? [];
  const leadMonth = candidates[0]?.month;
  // 지도 조작 막대의 ‹ › = 건물 번호 순서(101 → 102 → … → 410 → 410-1 → …)로 이동. 처음·끝에서는 반대쪽 끝으로 돈다
  const byNo = useMemo(() => {
    const key = (c: string) => c.split('-').map(Number);
    return buildings.filter((b) => codeOf(b)).sort((a, b) => {
      const [x, y] = [key(codeOf(a)), key(codeOf(b))];
      return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0);
    });
  }, [buildings]);
  const step = (k: number) => {
    if (!byNo.length) return;
    const ci = byNo.findIndex((b) => codeOf(b) === selCode);
    const b = byNo[ci < 0 ? (k > 0 ? 0 : byNo.length - 1) : (ci + k + byNo.length) % byNo.length];
    goTo(String(b.name), codeOf(b));
  };
  const whyQ = (name: string) => tlRows
    ? `${name} ${perLabel(cur, true)}${meter !== baseMeter ? ` ${meterLabel(meter)}` : ''} 왜 많이 썼어?`
    : meter !== 'electricity'
    ? `${name}${mMonth ? ` ${Number(mMonth)}월` : ''} ${meterLabel(meter)} 왜 많이 썼어?`
    : candidates.find((c) => c.name === name)?.q || `${name}${leadMonth ? ` ${Number(leadMonth.slice(5))}월` : ''} 왜 많이 썼어?`;

  // 예상 대비 % 분포(10%p 구간)
  const vals = mRows.map((r) => num(r.value)).filter((v): v is number => v !== null);
  const bins = Array.from({ length: 9 }, (_, i) => -30 + i * 10);
  const hist9 = bins.map((b, i) => vals.filter((v) => (i === 0 ? v < b + 10 : i === bins.length - 1 ? v >= b : v >= b && v < b + 10)).length);
  const selBin = selPct === null ? -1 : bins.findIndex((b, i) => (i === 0 ? selPct < b + 10 : i === bins.length - 1 ? selPct >= b : selPct >= b && selPct < b + 10));
  const hiMax = Math.max(1, ...hist9);
  // 같은 용도 건물 비교
  const peers = mRows.filter((r) => selMeta?.use && buildings.find((b) => codeOf(b) === String(r.building_code))?.use === selMeta.use && num(r.value) !== null)
    .sort((a, b) => (num(b.value) ?? 0) - (num(a.value) ?? 0));
  const peerVals = peers.map((r) => num(r.value)!).sort((a, b) => a - b);
  const median = peerVals.length ? peerVals[Math.floor(peerVals.length / 2)] : null;
  const rank = peers.findIndex((r) => String(r.building_code) === selCode);
  const maxAbs = Math.max(10, ...peers.map((r) => Math.abs(num(r.value) ?? 0)));
  const mMax = Math.max(1, ...monthly.map((m) => m.kwh));

  // 대화창 추천 질문: 대화 전 = 브리핑 후보(미리 계산된 답) + 고른 건물, 대화 뒤 = 마지막 답의 후속 질문. IT관 3D 중 = 방 질문
  const last = chat[chat.length - 1];
  const sugg = (detail ? ['IT관에서 가장 많이 쓰는 방은?', '310호 8월 왜 많이 썼어?', '9층에서 가장 많이 쓰는 방?']
    : last?.res.suggestions?.length ? last.res.suggestions
      : [...candidates.map((c) => c.q).filter(Boolean), ...(picked && !selCand ? [whyQ(picked)] : []), ...(brief?.suggestions ?? []).slice(2)])
    .filter((v, i, a) => a.indexOf(v) === i && !chat.some((e) => e.question === v)).slice(0, 3);
  const submit = () => { if (input.trim()) { void runAsk(input); setInput(''); } };

  // 질문 고르기: 주제별 예시(배포 전 로컬에서 의도대로 답이 나오는 문장만). 건물 이름은 지금 고른 건물
  // 발표 질문(현장 프로필 demo_questions): 배포 때 미리 계산된 검증 답 → 칩을 누르면 바로 정확한 답
  const demoQs: string[] = ((prof as unknown as { demo_questions?: string[] })?.demo_questions ?? []).filter(Boolean);
  const [topic, setTopic] = useState<string>('추천');
  useEffect(() => { if (demoQs.length) setTopic((t) => (t === '추천' ? '발표' : t)); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoQs.length]);
  const bName = picked ?? candidates[0]?.name ?? '';
  const TOPICS: Record<string, string[]> = {
    ...(demoQs.length ? { 발표: demoQs } : {}),
    추천: sugg,
    원인: bName ? [whyQ(bName), `${bName} 새벽·주말 사용이 늘었어?`, '지난주 이상한 건물 있어?'] : ['지난주 이상한 건물 있어?'],
    비교: bName ? [`${bName} 비슷한 건물이랑 비교해 줘`, '면적당 전기 사용량 Top 5 건물'] : ['면적당 전기 사용량 Top 5 건물'],
    순위: ['최근 달 전기 사용량 Top 5 건물', '면적당 전기 사용량 Top 5 건물', '지난주 이상한 건물 있어?'],
    추이: bName ? [`${bName} 최근 4주 ${primaryLabel} 추이는?`, `${T().site} 월별 ${primaryLabel} 추이는?`] : [`${T().site} 월별 ${primaryLabel} 추이는?`],
    절약: bName ? [`${bName} 어디서 아낄 수 있어?`, `${bName} 어떻게 해야 해?`] : [],
    ...(isPnu ? { IT관: ['IT관에서 가장 많이 쓰는 방은?', '310호 8월 왜 많이 썼어?'] } : {}), // 호실 데이터가 있는 현장만
    데이터: ['데이터 통합 현황'],
  };
  const chips = (TOPICS[topic] ?? sugg).filter((v, i, a) => v && a.indexOf(v) === i);

  // 음성 질문: 브라우저 음성 인식(한국어). 말이 끝나면 그 문장으로 바로 묻는다. 지원 안 하는 브라우저면 안내
  const [listening, setListening] = useState(false);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const toggleVoice = () => {
    if (listening) { recRef.current?.stop(); return; }
    const W = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec };
    const SR = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!SR) { say('이 브라우저는 음성 입력을 지원하지 않아요 (크롬·엣지·사파리에서 돼요)'); return; }
    if (busy) { say('지금 분석 중이에요. 끝나면 다시 말해 주세요'); return; }
    const rec = new SR();
    rec.lang = 'ko-KR'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (ev) => {
      let text = '';
      for (let i = 0; i < ev.results.length; i++) { text += ev.results[i][0].transcript; if (ev.results[i].isFinal) finalText = text; }
      setInput(text);
    };
    rec.onerror = (ev) => { say(ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? '마이크 사용을 허용해 주세요 (주소창 왼쪽 자물쇠 → 마이크)' : ev.error === 'no-speech' ? '말소리가 들리지 않았어요. 다시 눌러 말해 주세요' : `음성 인식 오류: ${ev.error}`); };
    rec.onend = () => { setListening(false); recRef.current = null; const q = finalText.trim(); if (q) { setInput(''); void runAsk(q); } };
    recRef.current = rec; setListening(true); rec.start();
  };
  useEffect(() => () => recRef.current?.stop(), []);

  return (
    <div className={`v2 ${mode}${detail ? ' detail' : ''}${ready ? ' ready' : ''}`} data-accent="sky">
      <div className="v2-map">
        <CampusMapPane rows={(mRows.length ? mRows : rows) as never} dataCodes={dataCodes} selected={picked} onPick={(name, code) => { if (code && (dataCodes.has(code) || rows.some((r) => String(r.building_code) === code))) pick(name); }}
          bare onStep={step} onDetail={setDetail} focus={focusReq} roomFocus={roomFocus} onFocusMiss={(code, near) => say(`${code}동은 지도에 위치가 없어 주변(${[...near].sort().join('·')}동)으로 옮겼어요`, true)} />
      </div>
      {/* 배경 빛 번짐: 지도 가장자리에 하늘·청록·보라 빛이 아주 천천히 흐른다(가운데 지도는 비워 둠) */}
      <div className="v2-aurora" aria-hidden="true"><i className="a1" /><i className="a2" /><i className="a3" /></div>
      <div className="v2-shade" aria-hidden="true" />

      {/* 상단 */}
      <header className="v2-nav">
        <a className="v2-brand" href={withDatasetHref(`${BASE_PATH}/`, dsId)} aria-label="건전지 — 건강한 전기 지키미"><BatteryLogo className="v2-logo" />건전지<small>건강한 전기 지키미</small></a>
        <span className="v2-spacer" />
        {/* 알림: 오른쪽 묶음 맨 왼쪽(펼쳐질 때 테마 버튼을 가리지 않게). 종을 누르면 알림 건물 번호가 왼쪽으로 펼쳐진다. 올리면 설명, 누르면 그 건물로, × = 알림 지우기 */}
        <div className={`v2-alerts${bellOpen ? ' open' : ''}`} ref={bellRef}>
          {bellOpen && (
            <ul className={`v2-alert-list${allAlerts ? ' all' : ''}`} aria-label="알림 건물">
              {live.length > shown.length && <li className="more" style={{ '--i': shown.length } as React.CSSProperties}><button onClick={() => setAllAlerts(true)}>외 {live.length - shown.length}곳</button></li>}
              {shown.map((a, i) => (
                <li key={a.key} style={{ '--i': shown.length - 1 - i } as React.CSSProperties} className={`${a.meter}${a.name === picked && a.meter === meter ? ' on' : ''}`}>
                  <button className="go" onClick={() => goTo(a.name, a.code, a.meter)} aria-describedby={`al-${a.key}`}>
                    <i>{a.label}</i>{a.code}<b style={{ color: a.name === picked && a.meter === meter ? undefined : pctColor(a.value) }}>+{Math.round(a.value)}%p</b>
                  </button>
                  <button className="x" onClick={() => saveDismissed([...dismissed, a.key])} aria-label={`${a.name} ${a.label} 알림 지우기`} title="알림 지우기">×</button>
                  <span className="tip" role="tooltip" id={`al-${a.key}`}><b>{a.name}</b><em>{a.label} · {a.when}{a.ref ? ' · 참고용' : ''}</em>{a.text}</span>
                </li>
              ))}
              {!live.length && (
                <li className="empty">새 알림이 없어요{dismissed.length > 0 && <button onClick={() => saveDismissed([])}>지운 알림 다시 보기</button>}</li>
              )}
            </ul>
          )}
          {/* 알림 수를 미터별로 나눠 보여 준다: ⚡ 전기 · 🔥 가스 */}
          <button className="v2-bell" onClick={() => setBellOpen((o) => !o)} aria-expanded={bellOpen}
            title={`알림 ${live.length}건 (전기 ${nElec} · 가스 ${nGas})`} aria-label={`알림 전기 ${nElec}건, 가스 ${nGas}건`}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 0 0-5-5.9V4a1 1 0 0 0-2 0v1.1A6 6 0 0 0 6 11v5l-2 2v1h16v-1z" fill="currentColor" /></svg>
            <span className={`cnt elec${nElec ? '' : ' zero'}`}><i aria-hidden="true">⚡</i>{nElec}</span>
            <span className={`cnt gas${nGas ? '' : ' zero'}`}><i aria-hidden="true">🔥</i>{nGas}</span>
          </button>
        </div>
        <button className={`v2-switch ${mode}`} role="switch" aria-checked={mode === 'light'} aria-label={mode === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
          onClick={() => setMode((m) => (m === 'dark' ? 'light' : 'dark'))}>
          <span className="ico moon" aria-hidden="true">☾</span><span className="ico sun" aria-hidden="true">☀</span><i aria-hidden="true" />
        </button>
      </header>
      {/* 사용 안내: 아래 지도 조작 막대 바로 오른쪽 */}
      <button className="v2-help dock" onClick={openTour} aria-label="사용 안내 다시 보기" title="사용 안내">?</button>

      {/* 제목 + 건물 번호 */}
      <section className="v2-title" aria-live="polite">
        {/* 브리핑이 오기 전에는 제목 자리만 비워 둔다(잠깐 '부산대 장전캠퍼스'가 보였다가 바뀌던 깜빡임 방지) */}
        <h1 style={!picked && !brief ? { visibility: 'hidden' } : undefined}>{picked ?? (meta?.name || (isPnu ? '부산대 장전캠퍼스' : ''))}<small>{selMeta ? `${selCode}${unitSuffix()} · ${selMeta.use ?? ''}${selMeta.sqm ? ` · ${fmt(selMeta.sqm)} m²` : ''}` : `${T().unit} ${total}개 · ${primaryLabel}`}</small></h1>
      </section>

      {/* 왼쪽: 건물 분석 · 캠퍼스 (LLM 없이 브리핑·meta 값으로) */}
      <aside className="v2-left">
        <Card id="b" head={<><b>{T().unit} 분석</b>
          {(meta?.meters?.length ?? 0) > 1 && (
            <span className="v2-meters" role="radiogroup" aria-label="미터">
              {meta!.meters!.map((m) => <button key={m} role="radio" aria-checked={meter === m} className={meter === m ? 'on' : ''} onClick={() => setMeter(m)}>{meterLabel(m)}</button>)}
            </span>
          )}
          {/* 칩은 기간만. 데이터 종류(가상·참고용)는 올리면 보이게(팀 규칙: 가상 데이터 표시) */}
          {perText && <small title={meterInfo(meter)?.reliability === 'reference' ? '참고용(예상 모델 오차 큼)' : isPnu ? '가상 데이터' : dataKind()}>{perText}</small>}</>} min={mins.includes('b')} onMin={toggleMin}>
          {!picked ? <p className="v2-empty">지도에서 건물을 고르세요</p> : (
            <>
              <div className="v2-stat">
                <div><b style={{ color: selPct !== null ? pctColor(selPct) : undefined }}>{pct(selPct)}</b><span>예상 대비{selRel !== null ? ` · ${T().site}보다 ${selRel > 0 ? '+' : ''}${selRel.toFixed(1)}%p` : ''}</span></div>
                <div className="r"><b>{sel ? (isWarn(sel) ? '주의' : '정상') : '–'}</b><span>{selCand ? '우선 조사' : '상태'}</span></div>
              </div>
              <div className="v2-tiles">
                <div><small>초과 사용</small><b>{selCand?.excess != null ? `${fmt(selCand.excess)}` : '–'}<em>{selCand?.excess != null ? ` ${EU()}` : ''}</em></b></div>
                {sel?.cluster ? <div><small>사용 패턴</small><b className="sm">{String(sel.cluster)}</b></div> : null}
                <div><small>{selMeta?.use ?? '같은 용도'} 순위</small><b>{rank >= 0 ? `${rank + 1}/${peers.length}` : '–'}</b></div>
                <div><small>용도 중앙값</small><b>{pct(median)}</b></div>
              </div>
              {peers.length > 1 && (
                <ul className="v2-bars">
                  {peers.slice(0, 4).map((r) => {
                    const v = num(r.value)!; const on = String(r.building_code) === selCode;
                    return (
                      <li key={String(r.building_code)} className={on ? 'on' : ''}>
                        <button onClick={() => pick(String(r.name))}><span>{String(r.name)}</span><i><b style={{ width: `${(Math.abs(v) / maxAbs) * 100}%` }} /></i><em>{pct(v)}</em></button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <button className="v2-link" onClick={() => void runAsk(whyQ(picked))} disabled={!!busy}>AI에게 원인 묻기 →</button>
            </>
          )}
        </Card>
        <Card id="c" head={<><b>{T().site}</b><small>{meterLabel(meter)} · {tlRows ? perLabel(cur, true) : briefMonth ? `${Number(briefMonth)}월` : meta?.period ? `${md(meta.period[0])}–${md(meta.period[1])}` : ''}</small></>} min={mins.includes('c')} onMin={toggleMin}>
          <div className="v2-tiles three">
            <div><small>정상</small><b>{normal}</b></div>
            <div title={`캠퍼스 기준선보다 +${thr}%p 이상 (종 알림과 같은 기준)`}><small>주의</small><b className="lime">{nWarn}</b></div>
            <div><small>우선 조사</small><b>{meter === baseMeter && !tlRows ? candidates.length : '–'}</b></div>
          </div>
          <div className="v2-histo">
            <small>{T().unit}별 예상 대비 분포{selBin >= 0 ? ` · 강조 = 고른 ${T().unit}` : ''}</small>
            <div>{hist9.map((h, i) => <i key={i} className={i === selBin ? 'on' : ''} style={{ height: `${(h / hiMax) * 100}%` }} title={`${bins[i]}%~ · ${h}곳`} />)}</div>
          </div>
          {monthly.length > 0 && (
            <div className="v2-months" aria-label={`${T().site} 월별 ${primaryLabel} 사용량`}>
              <small>월별 {primaryLabel} · 합계 {isPnu ? `${fmt(Math.round(monthly.reduce((a, m) => a + m.kwh, 0) / 1000))} MWh` : `${fmt(Math.round(monthly.reduce((a, m) => a + m.kwh, 0)))} ${EU()}`}</small>
              <div>{monthly.map((m) => <i key={m.month} className={m.month === (tlRows ? ser?.periods[cur]?.start.slice(0, 7) : leadMonth) ? 'on' : ''} title={`${Number(m.month.slice(5))}월 ${isPnu ? `${fmt(Math.round(m.kwh / 1000))} MWh` : `${fmt(Math.round(m.kwh))} ${EU()}`} · 누르면 지도를 이 달로`}
                onClick={() => { setPlaying(false); setUnit('month'); const k = series[`${meter}:month`]?.periods.findIndex((p) => p.start.startsWith(m.month)); setTi(k != null && k >= 0 ? k : Number(m.month.slice(5)) - 1); }}><b style={{ height: `${(m.kwh / mMax) * 100}%` }} /><span>{Number(m.month.slice(5))}</span></i>)}</div>
            </div>
          )}
        </Card>
      </aside>

      {/* 오른쪽: AI 분석 대화창(지도의 조작 버튼 막대는 이 창 바로 아래에 놓인다) */}
      {/* 시간 막대: 지도 아래 가운데. 단위(월·주·일) · 재생 · 끌기. '브리핑'을 누르면 브리핑 기간으로 돌아간다 */}
      {nPer > 0 && (
        <div className={`v2-time${ti === null ? ' idle' : ''}`} role="group" aria-label="지도 기간">
          <span className="v2-seg" role="radiogroup" aria-label="기간 단위">
            {(['month', 'week', 'day'] as const).map((u) => (
              <button key={u} role="radio" aria-checked={unit === u} className={unit === u ? 'on' : ''} onClick={() => changeUnit(u)}>{{ month: '월', week: '주', day: '일' }[u]}</button>
            ))}
          </span>
          <button className="v2-play" onClick={() => { if (!playing && cur >= nPer - 1) setTi(0); else if (ti === null) setTi(cur); setPlaying((p) => !p); }}
            aria-label={playing ? '멈춤' : '재생'} title={playing ? '멈춤' : '처음부터 차례로 보기'}>{playing ? '❚❚' : '▶'}</button>
          <b className="v2-time-label">{perLabel(cur)}</b>
          <input type="range" min={0} max={nPer - 1} value={cur} aria-label="기간" aria-valuetext={perLabel(cur, true)}
            onChange={(e) => { setPlaying(false); setTi(Number(e.target.value)); }} />
          {ti === null
            ? <small className="v2-time-note">브리핑 기간</small>
            : <button className="v2-time-reset" onClick={() => { setPlaying(false); setTi(null); setUnit('month'); }} title="브리핑 기간으로 돌아가기">브리핑 ↺</button>}
        </div>
      )}

      <div className="v2-rightcol" ref={colRef}>
      <aside className={`v2-chat full${aiMin ? ' min' : ''}`} aria-label="AI 분석" ref={chatRef}>
        {/* 탭(크롬 탭처럼): AI 분석 = 이 대화창, 분석 = 지금은 분석 대시보드(/dashboard/)로 이동. 나중에 이 창 안의 분석 화면으로 바꿀 자리 */}
        <header>
          <nav className="v2-ctabs" role="tablist" aria-label="오른쪽 창">
            <button role="tab" aria-selected="true" className="v2-ctab on">AI 분석</button>
            <a role="tab" aria-selected="false" className="v2-ctab" href={withDatasetHref(`${BASE_PATH}/dashboard/`, dsId)} title="브리핑·조사 카드·저장이 있는 분석 대시보드">분석</a>
          </nav>
          <button className="v2-minbtn" onClick={() => toggleMin('ai')} aria-expanded={!aiMin} aria-label={aiMin ? '펼치기' : '최소화'} title={aiMin ? '펼치기' : '최소화'}>{aiMin ? '+' : '−'}</button>
        </header>
        {!aiMin && <>
        <div className="v2-chat-log" ref={log} aria-live="polite">
          {!chat.length && !busy && <p className="v2-empty">건물 이상·원인·비교·대책을 물어보세요.{detail ? ' 지금은 IT관 기준으로 답해요.' : ''}</p>}
          {chat.map((e) => {
            const lines = e.res.answer.split('\n').map((l) => l.trim()).filter(Boolean);
            const head = lines.find((l) => !l.startsWith('-') && !l.startsWith('(')) ?? lines[0] ?? '';
            const pts = lines.filter((l) => l.startsWith('- ')).slice(0, 2).map((l) => l.slice(2));
            const on = resEntry?.id === e.id;
            return (
              <div key={e.id} className="v2-msg" data-msg={e.id}>
                <p className="q">{e.question}</p>
                {on ? (
                  // 펼친 답: 그래프·수치·근거를 대화 안 답 아래에 (오른쪽 열 = AI 분석 하나)
                  <div className="a full">
                    <AnswerCard key={e.id} entry={e} focus busy={!!busy} onAsk={(q) => void runAsk(q)} />
                  </div>
                ) : (
                  <button className="a short" onClick={() => setSelId(e.id)} aria-pressed={false} title="이 답의 그래프·수치 펼치기">
                    <b>{head}</b>
                    {pts.map((p) => <span key={p}>· {p}</span>)}
                    <em>그래프·수치 펼치기 ↓</em>
                  </button>
                )}
              </div>
            );
          })}
          {busy && <div className="v2-msg" aria-busy="true"><p className="q">{busy}</p>
            <p className="v2-wait" role="status"><span className="v2-spin" aria-hidden="true" /><span>분석 중… {waitSec}초<small>{waitSec >= 10 ? '서버를 깨우는 중일 수 있어요. 조금만 기다려 주세요' : '보통 10~30초 걸려요'}</small></span></p></div>}
        </div>
        <div className="v2-topics" role="tablist" aria-label="질문 주제">
          {Object.keys(TOPICS).filter((k) => !detail || k === '추천' || k === 'IT관').map((k) => (
            <button key={k} role="tab" aria-selected={topic === k} className={topic === k ? 'on' : ''} onClick={() => setTopic(k)}>{k}</button>
          ))}
        </div>
        {chips.length > 0 && <div className="v2-sugg">{chips.map((q) => <button key={q} onClick={() => void runAsk(q)} disabled={!!busy} title={q}>{q}</button>)}</div>}
        <form className="v2-ask" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <button type="button" className={`v2-mic${listening ? ' on' : ''}`} onClick={toggleVoice} aria-pressed={listening} aria-label={listening ? '음성 입력 멈추기' : '음성으로 질문하기'} title={listening ? '듣는 중… (누르면 멈춤)' : '음성으로 질문하기'}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z" /></svg>
          </button>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={listening ? '듣는 중… 말씀하세요' : busy ? '분석 중이에요…' : (dsId === DEFAULT_DATASET ? '질문하기 (예: 5월에 왜 많이 썼어?)' : '질문하기 (예: 오늘 뭐부터 봐야 돼?)')} aria-label="질문"
            onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} />
          <button type="submit" disabled={!input.trim() || !!busy} aria-label={busy ? '분석 중' : '보내기'} aria-busy={!!busy} className={busy ? 'busy' : ''}>{busy ? <span className="v2-spin sm" aria-hidden="true" /> : '↑'}</button>
        </form>
        </>}
      </aside>
      </div>
      {toast && <div className={`toast ${toast.ok ? 'ok' : ''}`} role="status">{toast.text}</div>}
      <IntroSplash />
      <Tour />
    </div>
  );
}
