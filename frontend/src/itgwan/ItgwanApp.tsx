'use client';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './itgwan.css';
import type { Floor, FloorsFile, Usage } from './data';
import { NON_METERED, apiGet, loadFloors, loadRoomUsage, loadWeek, mockUsage } from './data';
import {
  DOW, buildingAt, buildingDay, dateAt, dayOf, dayTotal, findAnomalies, floorDay, hourOf, indexRooms,
  activeAlertRooms, maxRoomKw, peakHour, topRoom, vsType, vsUsual, type Anomaly,
} from './analysis';
import { C, heatColor, heatGradient } from './tokens';
import type { SceneProps } from './Building3D';
import {
  RANGE, addDays, fetchAnomalies, fetchRoom, hourIndex, mondayOf, splitAnswer, weekSpan, ymd,
  type Answer, type TwinAnomaly, type TwinRoomDetail,
} from './twin';
import * as api from '@/lib/api';
import type { AskResponse, HistoryItem } from '@/lib/types';
import Plan2D from './Plan2D';
import CampusPlan from './CampusPlan';
import { FREE_AT, campusOpacity } from './Building3D';
import type { CampusBuilding, CampusFile, CampusStatus } from './Campus';

// 캠퍼스 이상 강조: 건물별 상태 API가 생기면 그 값으로 채운다. 근거 없는 고정 강조는 두지 않는다(IT관만 강조).
const CAMPUS_ALERTS = new Map<string, string>();
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

const Building3D = dynamic(() => import('./Building3D'), { ssr: false, loading: () => <div className="itg-loading">3D 불러오는 중…</div> });

type Focus = SceneProps['focus'];
// 발표 연출의 주인공 방: 지정이 없으면 API 대표 이상(첫 항목)의 방
const ENV_FOCUS = process.env.NEXT_PUBLIC_ITGWAN_FOCUS_ROOM || '';
const DATA_URL_SET = !!process.env.NEXT_PUBLIC_ITGWAN_DATA_URL;
const fmt = (v: number, d = 0) => v.toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });
const pctTxt = (v: number | null | undefined) => { if (v == null) return '–'; const r = Math.round(v); return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${fmt(Math.abs(r))}%`; };

/** 화면용 이상 한 건: API(/twin/anomalies) 또는 오프라인 자체 탐지 */
interface UiAnomaly {
  key: string; room: string; rooms: string[]; floor: number; title: string; detail: string; extra?: number;
  start?: string; end?: string; local?: Anomaly; month?: string;
}
type AskFocus = { room_id?: string; floor?: number; date?: string };

function hasWebGL() {
  try {
    if (new URLSearchParams(location.search).get('view') === '2d') return false; // 2D 강제(점검용)
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export default function ItgwanApp() {
  const [file, setFile] = useState<FloorsFile | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [apiAnoms, setApiAnoms] = useState<TwinAnomaly[] | null>(null); // null = API·스냅샷 모두 실패 → 자체 탐지
  const [snapshot, setSnapshot] = useState(false); // API 대신 배포 시점 스냅샷(/itgwan/anomalies.json)을 쓰는 중
  const [err, setErr] = useState('');
  const [hour, setHour] = useState(3 * 24 + 14);
  const [playing, setPlaying] = useState(false);
  const [exploded, setExploded] = useState(false);
  const [shadows, setShadows] = useState(false);
  const [bloom, setBloom] = useState(true);
  const [selFloor, setSelFloor] = useState<number | null>(null);
  const [selRoom, setSelRoom] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus>({ kind: 'ext', view: 'front' });
  const [mode, setMode] = useState<'exterior' | 'interior'>('exterior'); // 첫 화면 = 외관
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [asking, setAsking] = useState(false);
  const [weekBusy, setWeekBusy] = useState(false);
  const [webgl, setWebgl] = useState(true);
  const [ai, setAi] = useState<'idle' | 'asking' | 'ok' | 'fail'>('idle'); // AI 질문 상태 = 실제 /ask 결과로만
  const [copied, setCopied] = useState(false);
  const hist = useRef<HistoryItem[]>([]);
  const pendingLead = useRef<UiAnomaly | null>(null); // 캠퍼스 버튼: IT관에 도착하면 이 이상으로 이동
  const goLeadRef = useRef<((a: UiAnomaly) => void) | null>(null);

  // ---- 첫 화면 스크롤 서사: 캠퍼스(0) → IT관 하강(0.35) → 3/4 외관(0.7) → 대시보드(1). 캔버스는 고정, 스크롤 진행도가 카메라를 이끈다 ----
  const [campus, setCampus] = useState<CampusFile | null>(null);
  const [campusData, setCampusData] = useState<Set<string>>(new Set());
  const campusStatus: CampusStatus = useMemo(() => ({ data: campusData, alerts: CAMPUS_ALERTS }), [campusData]);
  const scroll = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [free, setFree] = useState(false);
  const rose = useRef<HTMLDivElement>(null); // 방위계(카메라 방위와 연동, 화면 표시 전용)
  useEffect(() => {
    fetch(`${BASE_PATH}/itgwan/campus.json`).then((r) => (r.ok ? r.json() : null)).then(setCampus).catch(() => setCampus(null));
    apiGet<{ buildings?: { building_id: string }[] }>('/meta').then((m) => setCampusData(new Set((m.buildings || []).map((b) => String(b.building_id))))).catch(() => {});
  }, []);
  useEffect(() => {
    let snap: ReturnType<typeof setTimeout> | undefined;
    const on = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 1;
      scroll.current = p;
      const el = rootRef.current;
      if (el) {
        const cap = Math.min(1, Math.max(0, (p - 0.22) / 0.12)) * (1 - Math.min(1, Math.max(0, (p - 0.6) / 0.12)));
        el.style.setProperty('--cap', cap.toFixed(3));
        el.style.setProperty('--map', campusOpacity(p).toFixed(3));
      }
      setFree(p >= FREE_AT);
      // 거의 다 내려왔으면 끝까지 붙여 준다(스냅)
      clearTimeout(snap);
      if (p > 0.8 && p < FREE_AT) snap = setTimeout(() => scrollTo({ top: max, behavior: 'smooth' }), 200);
    };
    on();
    addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on);
    return () => { removeEventListener('scroll', on); removeEventListener('resize', on); clearTimeout(snap); };
  }, [file, usage]);
  const skip = () => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
  // 캠퍼스로 돌아가면 IT관은 외관 첫 구도로 되돌려 둔다(다시 내려왔을 때 이어지게)
  useEffect(() => {
    if (free) {
      const a = pendingLead.current;
      pendingLead.current = null;
      if (a) goLeadRef.current?.(a);
      return;
    }
    setPlaying(false); setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null); setFocus({ kind: 'ext', view: 'front' });
  }, [free]);
  const pickCampus = (b: CampusBuilding) => { if (b.code === '102') skip(); };

  // 첫 화면: 대표 이상(API 첫 항목)의 주. 단 NEXT_PUBLIC_ITGWAN_DATA_URL 이 있으면 그 주. API가 안 되면 오프라인 가상.
  useEffect(() => {
    setWebgl(hasWebGL());
    (async () => {
      const f = await loadFloors();
      setFile(f);
      // API가 안 되면 배포 시점 스냅샷으로 같은 이야기(같은 이상)를 보여 준다. 그것도 없을 때만 화면 자체 탐지
      const an = await fetchAnomalies().catch(async () => {
        const r = await fetch(`${BASE_PATH}/itgwan/anomalies.json`);
        if (!r.ok) return null;
        const j = (await r.json()) as { anomalies?: TwinAnomaly[] };
        if (j.anomalies?.length) {
          setSnapshot(true);
          // 첫 호출 실패는 대개 Lambda 콜드 스타트(약 9초) → 뒤에서 한 번 더 불러 성공하면 실시간 목록으로 바꾼다
          // 바로 다시 부르면 새 Lambda가 또 콜드 스타트한다 → 5·15·30초 뒤 최대 3번
          (async () => {
            for (const wait of [5000, 10000, 15000]) {
              await new Promise((r) => setTimeout(r, wait));
              const live = await fetchAnomalies().catch(() => null);
              if (live?.length) { setApiAnoms(live); setSnapshot(false); return; }
            }
          })();
        }
        return j.anomalies ?? null;
      }).catch(() => null);
      setApiAnoms(an && an.length ? an : null);
      let u: Usage | null = null;
      if (!DATA_URL_SET && an?.[0]) {
        const sp = weekSpan(an[0].start);
        u = await loadWeek(sp.start, sp.days).catch(() => null);
      }
      if (!u) u = await loadRoomUsage(f.floors).catch(() => mockUsage(f.floors));
      setUsage(u);
      if (u.source === '팀 데이터') {
        const a = an?.find((x) => x.start <= ymd(addHours(u!.start, u!.hours - 1)) && x.end >= ymd(u!.start));
        setHour(Math.min(u.hours - 1, Math.max(0, a ? hourIndex(u.start, a.start > ymd(u.start) ? a.start : ymd(u.start), 14) : 14)));
      }
    })().catch((e) => setErr(String(e)));
  }, []);
  // 재생(타임랩스): 하루 ≈ 20초(1시간 ≈ 0.83초) — 하늘·창빛이 함께 바뀐다
  useEffect(() => {
    if (!playing || !usage) return;
    const t = setInterval(() => setHour((h) => (h + 1) % usage.hours), 833);
    return () => clearInterval(t);
  }, [playing, usage]);

  const floors = useMemo(() => file?.floors ?? [], [file]);
  const idx = useMemo(() => indexRooms(floors), [floors]);
  const online = usage?.source === '팀 데이터';
  const weekStart = usage ? ymd(usage.start) : '';
  const weekEnd = usage ? ymd(addHours(usage.start, usage.hours - 1)) : '';
  const roomOf = useCallback((roomId: string, floor?: number) => {
    for (const x of idx.values()) if (x.room.label === roomId && (floor == null || x.floor === floor)) return x.room.id;
    return null;
  }, [idx]);

  const localAnoms = useMemo(() => (usage && !apiAnoms ? findAnomalies(floors, usage) : []), [floors, usage, apiAnoms]);
  const anomalies: UiAnomaly[] = useMemo(() => {
    if (apiAnoms) {
      return apiAnoms.flatMap((a) => {
        const room = roomOf(String(a.room_id), a.floor);
        const extra = a.value - a.baseline;
        const mo = `${Number(a.month.slice(5))}월`;
        const detail = `${a.story} · ${mo} 전체 ${fmt(a.value)} kWh (기준 학기 최고 달 ${fmt(a.baseline)} kWh) · ${mo} 전체 초과 +${fmt(extra)} kWh`;
        return room ? [{ key: `${a.room_id}-${a.month}`, room, rooms: [room], floor: a.floor, title: a.title, detail, extra, start: a.start, end: a.end, month: mo }] : [];
      });
    }
    return localAnoms.map((a) => ({
      key: a.key, room: a.rooms[0], rooms: a.rooms, floor: a.floor, title: `${idx.get(a.rooms[0])?.label ?? ''} ${a.title}`, detail: a.detail, extra: a.extraKwh, local: a,
    }));
  }, [apiAnoms, localAnoms, roomOf, idx]);
  // 이번 주에 걸친 이상(라벨·층 점) / 지금 시각에 진행 중인 이상(빨간 맥동·창빛)
  const weekAnoms = useMemo(() => anomalies.filter((a) => a.local || (a.start! <= weekEnd && a.end! >= weekStart)), [anomalies, weekStart, weekEnd]);
  const alertRooms = useMemo(() => new Set(weekAnoms.flatMap((a) => a.rooms)), [weekAnoms]);
  const activeAlerts = useMemo(() => {
    if (!usage) return new Set<string>();
    if (!apiAnoms) return activeAlertRooms(localAnoms, hour);
    const d = ymd(dateAt(usage, hour));
    return new Set(weekAnoms.filter((a) => a.start! <= d && a.end! >= d).flatMap((a) => a.rooms));
  }, [usage, apiAnoms, localAnoms, weekAnoms, hour]);
  const norm = useMemo(() => (usage ? maxRoomKw(usage) : 1), [usage]);

  // 방 상세(/twin/room): 고른 방 × 지금 날짜
  const curDate = usage ? ymd(dateAt(usage, hour)) : '';
  const [detail, setDetail] = useState<TwinRoomDetail | null>(null);
  const cache = useRef(new Map<string, TwinRoomDetail>());
  const selLabel = selRoom ? idx.get(selRoom)?.room.label : undefined;
  useEffect(() => {
    if (!online || !selLabel || !curDate) { setDetail(null); return; }
    const k = `${selLabel}|${curDate}`;
    const hit = cache.current.get(k);
    if (hit) { setDetail(hit); return; }
    let live = true;
    fetchRoom(selLabel, curDate).then((d) => { cache.current.set(k, d); if (live) setDetail(d); }).catch(() => live && setDetail(null));
    return () => { live = false; };
  }, [online, selLabel, curDate]);

  // 주 이동: 그 날짜가 든 주를 /twin 으로 다시 읽고, 그 날 h시로
  const goDate = useCallback(async (date: string, h: number) => {
    if (!usage) return;
    const sp = weekSpan(date);
    const target = date < sp.start ? sp.start : date;
    if (sp.start === ymd(usage.start) && sp.days * 24 === usage.hours) { setHour(hourIndex(usage.start, target, h)); return; }
    if (!online) return;
    setWeekBusy(true);
    try {
      const u = await loadWeek(sp.start, sp.days);
      setUsage(u);
      setHour(Math.min(u.hours - 1, Math.max(0, hourIndex(u.start, target, h))));
    } catch {
      setAnswer({ head: '그 주 데이터를 불러오지 못했어요 (API 연결 확인).', points: [], basis: null });
    } finally {
      setWeekBusy(false);
    }
  }, [usage, online]);

  // 발표 오프닝 자동 연출(약 24초): 대표 이상의 주 낮 외관 → 해 지며 창빛(그 방만 밝음) → 그 방으로 줌 → 내부 분해·방 패널
  const [directing, setDirecting] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopDirect = () => { timers.current.forEach(clearTimeout); timers.current = []; setDirecting(false); };
  const startDirect = async () => {
    stopDirect();
    const lead = anomalies.find((a) => idx.get(a.room)?.room.label === ENV_FOCUS) ?? anomalies[0];
    const target = (ENV_FOCUS && roomOf(ENV_FOCUS)) || lead?.room || '903';
    const info = idx.get(target);
    if (!info || !usage) return;
    setDirecting(true); setPlaying(false);
    setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null);
    setFocus({ kind: 'ext', view: 'front' });
    // 시작 시각: API 이상이면 그 이상 첫날 9시(→22시), 오프라인 시나리오면 목 14시(→금 03시)
    let k0 = 3 * 24 + 14;
    if (lead?.start && online) {
      await goDate(lead.start, 9);
      k0 = -1; // goDate가 이미 맞춤
    } else setHour(k0);
    const at = (ms: number, f: () => void) => timers.current.push(setTimeout(f, ms));
    for (let i = 1; i <= 13; i++) at(900 * i, () => setHour((h) => (k0 < 0 ? h + 1 : k0 + i)));
    at(13000, () => setFocus({ kind: 'ext', view: 'zoom', room: target }));
    at(18000, () => { setMode('interior'); setExploded(true); setSelRoom(target); setSelFloor(info.floor); setFocus({ kind: 'room', id: target }); });
    at(24000, () => setDirecting(false));
  };
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  if (err) return <div className="itg-root"><div className="itg-loading">불러오기 실패: {err}</div></div>;
  if (!file || !usage) return <div className="itg-root"><div className="itg-loading">IT관 데이터 불러오는 중…</div></div>;

  const day = dayOf(usage, hour);
  const dowOf = (d: number) => (usage.start.getDay() + 6 + d) % 7; // 월=0
  const now = dateAt(usage, hour);
  const nowKw = buildingAt(usage, hour);
  const todayKwh = buildingDay(usage, day);
  const peak = peakHour(usage, day);

  // 방·층을 고르면 내부 보기로(외피 페이드 → 층 분해 → 방 히트맵)
  const pickRoom = (id: string) => {
    const info = idx.get(id);
    if (!info) return;
    setMode('interior'); setExploded(true);
    setSelRoom(id); setSelFloor(info.floor); setFocus({ kind: 'room', id });
  };
  const pickFloor = (level: number | null) => {
    setMode('interior'); if (level === null) setExploded(true);
    setSelRoom(null); setSelFloor(level); setFocus(level === null ? { kind: 'building' } : { kind: 'floor', level });
  };
  const exterior = (view: 'front' | 'rear' | 'corner') => {
    setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null); setFocus({ kind: 'ext', view });
  };
  const goAnomaly = async (a: UiAnomaly) => {
    if (a.local) setHour(a.local.hour);
    else if (a.start) await goDate(a.start, 14);
    pickRoom(a.room);
  };
  goLeadRef.current = (a) => { void goAnomaly(a); };
  const lead = anomalies[0];
  const goLead = () => { if (!lead) return; pendingLead.current = lead; skip(); };

  // 현장 확인 메모: 시설 담당자에게 그대로 붙여 넣을 텍스트(관측과 확인할 것을 분리, 원인은 단정하지 않음)
  const copyMemo = (floorLabel: string, roomLabel: string, roomName: string, a?: UiAnomaly) => {
    const lines = [
      `[IT관 현장 확인 요청] ${roomLabel} ${roomName} (${floorLabel})`,
      a?.month && a.start
        ? `기간: 2026년 ${a.month} (대표 확인 주 ${fmtDay(a.start)}–${fmtDay(addDays(a.start, 6))})`
        : `기간: ${curDate}`,
      '근거: 1~10월 가상 데이터(팀 생성) 사후 분석',
      `관측: ${a ? a.detail : `${curDate} 하루 ${fmt(dayTotal(usage, sel!.room.id, day), 1)} kWh`}`,
      '확인할 것:',
      '- 장비(PC·서버·실습 장비) 가동 기록',
      '- 수업 외 사용 신청(방학 특강·연구) 여부',
      '- 공조(냉난방)·조명 스케줄 설정',
    ];
    const text = lines.join('\n');
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 2000); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    else fallbackCopy(text, done);
  };

  // ---- 질문: POST /ask → 답변 + focus(방·층·날짜)로 화면 이동. API가 안 되면 로컬 규칙 ----
  const ask = async (text: string) => {
    const s = text.trim();
    if (!s) return;
    setQ(s); setAsking(true); setAi('asking');
    try {
      const res = (await api.ask(s, 'itgwan', hist.current)) as AskResponse & { focus?: AskFocus };
      setAi('ok');
      hist.current = [...hist.current, { role: 'user' as const, content: s }, { role: 'assistant' as const, content: res.answer }].slice(-6);
      setAnswer(splitAnswer(res.answer || ''));
      const f = res.focus;
      if (f?.date) await goDate(f.date, 14);
      const rid = f?.room_id ? roomOf(String(f.room_id), f.floor) : null;
      if (rid) pickRoom(rid);
      else if (f?.floor != null) pickFloor(f.floor);
    } catch {
      setAi('fail');
      setAnswer({ ...splitAnswer(localAsk(s)), offline: true });
    } finally {
      setAsking(false);
    }
  };
  const localAsk = (s: string): string => {
    const room = s.match(/(\d{3,4}(?:-\d)?)\s*호?/);
    const fl = s.match(/(지하\s*1|B1|\d{1,2})\s*층/i);
    const D = DOW[dowOf(day)];
    if (/가장|제일|최대|top|많이 쓰/i.test(s) && !room) {
      const t = topRoom(floors, usage, day);
      const info = idx.get(t.id)!;
      pickRoom(t.id);
      return `${D}요일 가장 많이 쓴 방은 ${info.label} ${info.room.label} ${info.room.name} — 하루 ${fmt(t.kwh)} kWh (건물 전체의 ${fmt((t.kwh / todayKwh) * 100, 1)}%)`;
    }
    if (room && roomOf(room[1])) {
      const id = roomOf(room[1])!;
      const info = idx.get(id)!;
      pickRoom(id);
      const a = anomalies.find((x) => x.rooms.includes(id));
      const vt = vsType(floors, usage, id, day);
      return `${info.label} ${info.room.label} ${info.room.name}: ${D}요일 ${fmt(dayTotal(usage, id, day), 1)} kWh — 같은 유형(${vt?.type}) 면적당 중앙값 대비 ${pctTxt(vt?.pct)}` + (a ? `\n- 이상: ${a.title}` : '');
    }
    if (fl) {
      const level = /지하|B1/i.test(fl[1]) ? 0 : Number(fl[1]);
      const f = floors.find((x) => x.level === level);
      if (f) {
        pickFloor(level);
        const top = f.rooms.filter((r) => usage.rooms[r.id]).map((r) => ({ r, v: dayTotal(usage, r.id, day) })).sort((a, b) => b.v - a.v)[0];
        const a = anomalies.find((x) => x.floor === level);
        return `${f.label} ${D}요일 ${fmt(floorDay(usage, f, day))} kWh, 가장 많이 쓴 방 ${top?.r.label} ${top?.r.name}(${fmt(top?.v ?? 0)} kWh)` + (a ? `\n- 이상: ${a.title}` : '');
      }
    }
    if (/이상|문제|낭비|야간|주말/.test(s)) {
      if (anomalies[0]) void goAnomaly(anomalies[0]);
      return anomalies.length ? `이상 ${anomalies.length}건\n` + anomalies.slice(0, 3).map((a) => `- ${a.title}`).join('\n') : '이상 징후가 없어요.';
    }
    return '예: "9층", "310", "이상", "가장 많이 쓰는 방"';
  };

  const labels = weekAnoms.map((a) => ({ room: a.room, text: a.extra != null && a.extra > 0 ? `◆ ${a.title.split(' · ')[0]} · ${a.month ? `${a.month} 전체 ` : ''}초과 ${fmt(a.extra)} kWh` : a.title }));
  if (selRoom && !alertRooms.has(selRoom)) {
    const info = idx.get(selRoom)!;
    labels.push({ room: selRoom, text: `${info.room.label} ${info.room.name} · ${fmt(usage.rooms[selRoom]?.[hour] ?? 0, 1)} kW` });
  }
  // 타임라인 표시: 이상이 진행 중인 날의 14시
  const ticks = weekAnoms.flatMap((a) => {
    if (a.local) return [{ key: a.key, k: a.local.hour, title: a.title }];
    const out: { key: string; k: number; title: string }[] = [];
    for (let d = 0; d < usage.hours / 24; d++) {
      const ds = ymd(addHours(usage.start, d * 24));
      if (ds >= a.start! && ds <= a.end!) { out.push({ key: `${a.key}-${d}`, k: d * 24 + 14, title: a.title }); }
    }
    return out;
  });

  const sel = selRoom ? idx.get(selRoom) : null;
  const selAnom = selRoom ? anomalies.find((a) => a.rooms.includes(selRoom)) : undefined;

  return (
    <>
    <div className="itg-scrollspace" aria-hidden="true" />
    <div className={`itg-root ${free ? 'free' : 'story'}${answer ? ' answering' : ''}`} ref={rootRef}>
      <div className="itg-canvas">
        {webgl ? (
          <Building3D floors={floors} usage={usage} hour={hour} norm={norm} exploded={exploded} shadows={shadows} bloom={bloom}
            selectedFloor={selFloor} selectedRoom={selRoom} alertRooms={alertRooms} labels={labels} focus={focus} onPickRoom={pickRoom} mode={mode} activeAlerts={activeAlerts}
            scroll={scroll} campus={campus} campusStatus={campusStatus} overlay={overlay} onCampusPick={pickCampus}
            onAzimuth={(deg) => { if (rose.current) rose.current.style.transform = `rotate(${(-deg).toFixed(1)}deg)`; }} />
        ) : !free && campus ? (
          <CampusPlan campus={campus} status={campusStatus} onPick={pickCampus} />
        ) : (
          <Plan2D floors={floors} usage={usage} hour={hour} norm={norm} level={selFloor ?? anomalies[0]?.floor ?? 1}
            selected={selRoom} alerts={activeAlerts} marked={alertRooms} onPick={pickRoom} />
        )}
      </div>

      <header className="itg-top">
        <div className="itg-brand">
          <b>부산대학교 IT관</b>
          <span>102동 · 지하1층·지상10층 · 13,161㎡ · 학교 최초 BEMS</span>
        </div>
        <div className="itg-week" aria-label="주 이동">
          <button onClick={() => goDate(addDays(mondayOf(weekStart), -7), hourOf(hour))} disabled={!online || weekBusy || weekStart <= RANGE.min} aria-label="이전 주">
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M11 2L4 8l7 6z" /></svg>
          </button>
          <label>
            <span>{fmtDay(weekStart)} – {fmtDay(weekEnd)}</span>
            <input type="date" min={RANGE.min} max={RANGE.max} value={curDate} disabled={!online || weekBusy}
              onChange={(e) => e.target.value && goDate(e.target.value, hourOf(hour))} aria-label="날짜 선택" />
          </label>
          <button onClick={() => goDate(addDays(mondayOf(weekStart), 7), hourOf(hour))} disabled={!online || weekBusy || weekEnd >= RANGE.max} aria-label="다음 주">
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M5 2l7 6-7 6z" /></svg>
          </button>
          {weekBusy && <small>불러오는 중…</small>}
        </div>
        <div className="itg-top-r">
          <span className="itg-badge" title={usage.label}>{online ? (usage.label ? shortLabel(usage.label) : '가상 데이터 · 팀 생성') : '오프라인 가상'}</span>
          <a className="itg-link" href="../">캠퍼스 대시보드 →</a>
        </div>
      </header>

      <aside className="itg-left">
        {/* 계측 텍스트 블록: 실제 값만(가짜 지표 없음) */}
        <section className="itg-card hud-sys">
          <p>데이터 <b>가상(팀 생성)</b> · {online ? <b>1~10월 사후 분석</b> : <b className="warn">화면 내장 가상 주</b>}</p>
          <p>이상 목록 <b className={apiAnoms && !snapshot ? 'ok' : 'warn'}>{apiAnoms ? (snapshot ? '저장본' : '실시간') : '화면 계산'}</b>
            {' · '}AI 질문 <b className={ai === 'ok' ? 'ok' : ai === 'fail' ? 'warn' : ''}>{{ idle: '대기', asking: '묻는 중', ok: '응답 성공', fail: '실패(로컬 답변)' }[ai]}</b></p>
          <p>호실 <b>{floors.reduce((n, f) => n + f.rooms.filter((r) => r.id !== 'B1-MECH').length, 0)}개</b> · <b>{ymd(now)} ({DOW[dowOf(day)]})</b></p>
          <p className="big"><span>{hourOf(hour)}–{hourOf(hour) + 1}시 평균 전력</span><b>{fmt(nowKw)}</b><i>kW</i></p>
          <p>하루 합계 <b>{fmt(todayKwh)} kWh</b> · 최대 <b>{hourOf(peak.k)}시대 {fmt(peak.kw)} kW</b></p>
        </section>
        <section className="itg-card">
          <h3>이상 후보 {anomalies.length}건 <small>{apiAnoms ? '1~10월 사후 분석 · 학기 최고 달·같은 용도 대비' : '같은 유형 방 대비 (화면 계산)'}</small></h3>
          <div className="itg-alerts">
            {anomalies.map((a) => (
              <button key={a.key} className={`itg-alert ${alertRooms.has(a.room) ? '' : 'off'}`} onClick={() => goAnomaly(a)}>
                <i className="dot" />
                <span><b>{a.title}</b><small>{a.detail}{a.start ? ` · 대표 확인 주 ${fmtDay(a.start)}–${fmtDay(addDays(a.start, 6))}` : ''}</small></span>
              </button>
            ))}
          </div>
        </section>
        <section className="itg-card">
          <h3>층별 한눈에 <small>{DOW[dowOf(day)]}요일 kWh</small></h3>
          <LevelMap floors={floors} usage={usage} day={day} hour={hour} norm={norm} alert={activeAlerts} sel={selFloor} onPick={pickFloor} />
        </section>
      </aside>

      <nav className="itg-floors" aria-label="층 선택">
        <button className={selFloor === null ? 'on' : ''} aria-pressed={selFloor === null} onClick={() => pickFloor(null)}>전체</button>
        {[...floors].reverse().map((f) => (
          <button key={f.level} className={selFloor === f.level ? 'on' : ''} aria-pressed={selFloor === f.level} onClick={() => pickFloor(f.level)}>
            {f.label}{weekAnoms.some((a) => a.floor === f.level) && <i className="dot" />}
          </button>
        ))}
      </nav>

      {sel && (
        <aside className="itg-room">
          <div className="itg-room-h">
            <span>{sel.label} · {sel.room.use || sel.room.type}</span>
            <button aria-label="닫기" onClick={() => { setSelRoom(null); setFocus(selFloor === null ? { kind: 'building' } : { kind: 'floor', level: selFloor }); }}>×</button>
          </div>
          <h2>{sel.room.label} {sel.room.name}</h2>
          {/* 선택 날짜를 질문에 넣는다(날짜를 바꾼 뒤 물어도 그 날을 설명) */}
          <button className="itg-why" onClick={() => ask(`IT관 ${sel.room.label}호 ${curDate} 왜 그래?`)} disabled={asking}>
            {asking ? '조사 중…' : `${sel.room.label}호 원인 후보 조사`}
          </button>
          <button className="itg-memo" onClick={() => copyMemo(sel.label, sel.room.label, sel.room.name, selAnom)}>{copied ? '복사됨 ✓' : '현장 확인 메모 복사'}</button>
          <p className="itg-post">1~10월 가상 데이터 사후 분석 · {fmtDay(curDate)} 기준</p>
          {selAnom && <p className="itg-warn">{selAnom.detail}{selAnom.start ? ` · 대표 확인 주 ${fmtDay(selAnom.start)}–${fmtDay(addDays(selAnom.start, 6))}` : ''}</p>}
          {detail && detail.room_id === sel.room.label ? (
            <RoomDetail d={detail} hour={hourOf(hour)} />
          ) : (
            <LocalRoom usage={usage} floors={floors} id={sel.room.id} day={day} hour={hour} norm={norm} dow={DOW[dowOf(day)]} hideUsual={!!selAnom} />
          )}
        </aside>
      )}

      <footer className="itg-bottom">
        <div className="itg-time">
          <button className="itg-play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? '일시정지' : '재생'}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor">
              {playing ? <><rect x="3" y="2" width="3.5" height="12" /><rect x="9.5" y="2" width="3.5" height="12" /></> : <path d="M4 2l10 6-10 6z" />}
            </svg>
          </button>
          <div className="itg-track">
            <input type="range" min={0} max={usage.hours - 1} value={hour} onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} aria-label="시각" />
            <div className="itg-ticks">
              {Array.from({ length: Math.floor(usage.hours / 24) }, (_, d) => (
                <span key={d} style={{ left: `${(d * 24 / usage.hours) * 100}%` }} className={dowOf(d) >= 5 ? 'we' : ''}>{DOW[dowOf(d)]}</span>
              ))}
              {ticks.map((t) => <i key={t.key} className="tick" style={{ left: `${(t.k / usage.hours) * 100}%` }} title={t.title} />)}
            </div>
          </div>
          <div className="itg-toggles">
            {webgl && (
              <span className="itg-seg" role="group" aria-label="보기">
                <button className={mode === 'exterior' ? 'on' : ''} aria-pressed={mode === 'exterior'} onClick={() => exterior('front')}>외관</button>
                <button className={mode === 'interior' ? 'on' : ''} aria-pressed={mode === 'interior'} onClick={() => pickFloor(null)}>층별 내부</button>
              </span>
            )}
            {/* 발표·점검용 부가 기능은 접어 둔다(주 조작 = 외관/층별·층·시간) */}
            <details className="itg-more">
              <summary>보기 설정</summary>
              <div className="itg-more-menu">
                <button className={`itg-direct ${directing ? 'on' : ''}`} onClick={() => (directing ? stopDirect() : startDirect())}>
                  {directing ? '연출 정지' : '자동 연출'}
                </button>
                {webgl && <button className={mode === 'exterior' && (focus as { view?: string }).view === 'rear' ? 'on' : ''} onClick={() => exterior('rear')}>뒤(필로티)</button>}
                {webgl && mode === 'interior' && <button className={exploded ? 'on' : ''} onClick={() => setExploded((v) => !v)}>층 분해</button>}
                {webgl && <button className={bloom ? 'on' : ''} onClick={() => setBloom((v) => !v)}>발광</button>}
                {webgl && <button className={shadows ? 'on' : ''} onClick={() => setShadows((v) => !v)}>그림자</button>}
              </div>
            </details>
          </div>
        </div>
        <form className="itg-ask" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder='IT관에 물어보세요 — "310호 왜 그래?", "9층", "가장 많이 쓰는 방"' aria-label="질문" />
          <button type="submit" disabled={asking}>{asking ? '…' : '묻기'}</button>
        </form>
        {answer && (
          <div className="itg-answer">
            <b>{answer.head}</b>
            {answer.points.length > 0 && <ul>{answer.points.map((p) => <li key={p}>{p}</li>)}</ul>}
            {(answer.basis || answer.offline) && <small>{answer.offline ? '로컬 규칙 답변(API 연결 안 됨)' : `기준: ${answer.basis}`}</small>}
            <button className="x" aria-label="답변 닫기" onClick={() => setAnswer(null)}>×</button>
          </div>
        )}
      </footer>

      {/* 사용량 색 범례: 방별 kW, 0 ~ 색 기준값(상위 2% kW) + 이상 */}
      <div className="itg-legend hud-scale">
        <i className="bar" style={{ background: heatGradient() }} />
        <div className="ticks">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => <span key={t} style={{ left: `${t * 100}%` }}>{fmt(norm * t, norm < 10 ? 1 : 0)}{t === 1 ? '+' : ''}</span>)}
        </div>
        <div className="keys"><span className="k-al">◆ 이상 후보</span><span className="k-sel">□ 선택</span><small>호실별 전력 사용량 (kW, 시간 평균)</small></div>
      </div>

      {/* 방위계: 바깥 링은 회전, 안쪽 방위는 카메라 방위를 따라 돈다 */}
      <div className="hud-compass" aria-hidden="true">
        <i className="spin" />
        <div className="rose" ref={rose}><b className="dir-n">N</b><b className="dir-e">E</b><b className="dir-s">S</b><b className="dir-w">W</b><i className="needle" /></div>
      </div>

      {/* 스크롤 단계 겹침: 배지·툴팁(Campus가 직접 그림), IT관 캡션, 출처, 건너뛰기 */}
      <div className="cmp-overlay" ref={overlay}><div className="cmp-tip" /></div>
      <div className="cmp-caption" aria-hidden={free}><span className="cmp-badge me">102</span><b>IT관</b></div>
      <p className="cmp-credit">{campus?.source ?? '© OpenStreetMap contributors · 건물 번호: 부산대학교 캠퍼스맵'}</p>
      {!free && <button className="cmp-skip" onClick={skip}>IT관으로 바로 가기</button>}
      {!free && lead && (
        <button className="cmp-cta" onClick={goLead}>
          IT관 {idx.get(lead.room)?.room.label}호 · {(lead.title.split(' · ')[1] ?? '').replace(/\s*[+−-][\d,.]+%$/, '')} 초과 사용 조사
        </button>
      )}
    </div>
    </>
  );
}

const addHours = (d: Date, h: number) => new Date(d.getTime() + h * 3600e3);
function fallbackCopy(text: string, done: () => void) {
  const t = document.createElement('textarea');
  t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
  document.body.appendChild(t); t.select();
  try { document.execCommand('copy'); done(); } finally { t.remove(); }
}
const fmtDay = (s: string) => (s ? `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}` : '');
const shortLabel = (s: string) => s.replace(/\s*\(.*\)\s*$/, '') + ' · 팀 생성';

/** /twin/room 상세: KPI 4개 + 24시간 실제(실선)·평소(점선) + 이 달 맥락 */
function RoomDetail({ d, hour }: { d: TwinRoomDetail; hour: number }) {
  const s = d.summary;
  const m = d.month;
  const max = Math.max(1e-6, ...d.hourly.flatMap((x) => [x.kwh, x.usual_kwh]));
  const X = (h: number) => 30 + h * (206 / 23); // 왼쪽 26px = Y축 눈금
  const Y = (v: number) => 64 - (v / max) * 56;
  const line = (k: 'kwh' | 'usual_kwh') => d.hourly.map((x, i) => `${i ? 'L' : 'M'}${X(x.hour).toFixed(1)},${Y(x[k]).toFixed(1)}`).join('');
  const mMax = m ? Math.max(m.kwh, m.term_max_kwh, m.peers_median_kwh, 1e-6) : 1;
  const mon = (v: string | number) => `${Number(String(v).slice(-2))}월`;
  return (
    <>
      <div className="itg-kpi4">
        <div><span>하루 합계 ({fmtDay(d.date)})</span><b>{fmt(s.day_kwh, 1)}<i>kWh</i></b></div>
        <div><span>평소 대비</span><b className={(s.vs_usual_pct ?? 0) > 20 ? 'up' : ''}>{pctTxt(s.vs_usual_pct)}</b><small>평소 {fmt(s.usual_kwh, 1)} kWh</small></div>
        {m && <div><span>{mon(m.month)} 전체 vs 학기 최고 달</span><b className={m.vs_term_max_pct > 0 ? 'up' : ''}>{pctTxt(m.vs_term_max_pct)}</b><small>{mon(m.month)} vs {mon(m.term_max_month)}</small></div>}
        <div><span>수업 시간</span><b>{fmt(s.class_hours ?? 0)}<i>시간</i></b><small>{[s.term, s.day_type].filter(Boolean).join(' · ')}{m ? ` · 이 달 ${fmt(m.class_hours)}시간` : ''}</small></div>
      </div>
      <svg className="itg-line" viewBox="0 0 240 70" role="img" aria-label="24시간 실제와 평소">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={28} x2={238} y1={Y(max * t)} y2={Y(max * t)} stroke="#94A3B8" strokeOpacity={0.18} />
            <text x={25} y={Y(max * t) + 3} textAnchor="end" fontSize={9} fill="#94A3B8">{fmt(max * t, max < 10 ? 1 : 0)}</text>
          </g>
        ))}
        <line x1={X(hour)} x2={X(hour)} y1={4} y2={66} stroke={C.mark} strokeOpacity={0.7} />
        <path d={line('usual_kwh')} fill="none" stroke={C.accent} strokeOpacity={0.4} strokeWidth={1.2} strokeDasharray="3 3" />
        <path d={line('kwh')} fill="none" stroke={C.accent} strokeWidth={1.6} />
      </svg>
      <div className="itg-bars-x" style={{ paddingLeft: '12.5%' }}><span>0시</span><span>6</span><span>12</span><span>18</span><span>23시</span></div>
      <div className="itg-line-key"><i className="solid" />실제 <i className="dash" />평소(같은 요일·시각 평균) · 단위 kWh/시간</div>
      {m && (
        <div className="itg-month">
          {[
            { k: `${mon(m.month)} 전체`, v: m.kwh, hot: true },
            { k: `학기 최고 달 (${mon(m.term_max_month)})`, v: m.term_max_kwh },
            { k: `같은 용도 중앙값${m.peers_use ? ` (${m.peers_use} ${m.peers_n ?? ''}곳)` : ''}`, v: m.peers_median_kwh },
          ].map((r) => (
            <div key={r.k} className="row">
              <span>{r.k}</span>
              <i style={{ width: `${(r.v / mMax) * 100}%`, background: r.hot ? C.alert : C.accent, opacity: r.hot ? 1 : 0.45 }} />
              <b>{fmt(r.v)} kWh</b>
            </div>
          ))}
        </div>
      )}
      <small className="itg-area">{d.label ?? '가상 데이터'}</small>
    </>
  );
}

/** 오프라인(API 없음): 화면이 가진 1주 데이터로 계산한 방 요약 */
function LocalRoom({ usage, floors, id, day, hour, norm, dow, hideUsual }: {
  usage: Usage; floors: Floor[]; id: string; day: number; hour: number; norm: number; dow: string; hideUsual: boolean;
}) {
  const v = vsUsual(usage, id, day);
  const t = vsType(floors, usage, id, day);
  const row = (usage.rooms[id] || []).slice(day * 24, day * 24 + 24);
  const max = Math.max(1e-6, ...row);
  return (
    <>
      <div className="itg-kpi2">
        <div><span>지금</span><b>{fmt(usage.rooms[id]?.[hour] ?? 0, 1)}<i>kW</i></b></div>
        <div><span>{dow}요일 합계</span><b>{fmt(v.today, 1)}<i>kWh</i></b></div>
      </div>
      {t && <div className="itg-vs">같은 유형({t.type} {t.n}곳) 면적당 중앙값 대비 <b className={t.pct > 50 ? 'up' : ''}>{pctTxt(t.pct)}</b></div>}
      {!hideUsual && <div className="itg-vs">평소 같은 요일 대비 <b className={v.pct > 20 ? 'up' : ''}>{pctTxt(v.pct)}</b> <small>(평소 {fmt(v.usual, 1)} kWh)</small></div>}
      <svg className="itg-bars" viewBox="0 0 240 70" role="img" aria-label="24시간 사용량">
        {row.map((x, h) => <rect key={h} x={h * 10} y={66 - (x / max) * 60} width={8} height={Math.max(1, (x / max) * 60)} fill={C.accent} fillOpacity={h === hourOf(hour) ? 1 : 0.45} />)}
      </svg>
      <div className="itg-bars-x"><span>0시</span><span>6</span><span>12</span><span>18</span><span>23시</span></div>
    </>
  );
}

function LevelMap({ floors, usage, day, hour, norm, alert, sel, onPick }: {
  floors: Floor[]; usage: Usage; day: number; hour: number; norm: number; alert: Set<string>; sel: number | null; onPick: (l: number) => void;
}) {
  const totals = floors.map((f) => floorDay(usage, f, day));
  const max = Math.max(1, ...totals);
  return (
    <div className="itg-levels">
      {[...floors].reverse().map((f) => {
        const i = floors.indexOf(f);
        const rooms = f.rooms.filter((r) => !NON_METERED.includes(r.type) && r.type !== 'EV' && r.type !== '화장실');
        return (
          <button key={f.level} className={`row ${sel === f.level ? 'on' : ''}`} onClick={() => onPick(f.level)}>
            <span className="lv">{f.label}</span>
            <span className="cells">
              {rooms.slice(0, 22).map((r) => (
                <i key={r.id} style={{ background: alert.has(r.id) ? C.alert : heatColor((usage.rooms[r.id]?.[hour] ?? 0) / norm) }} title={`${r.label} ${r.name}`} />
              ))}
            </span>
            <span className="bar"><i style={{ width: `${(totals[i] / max) * 100}%` }} /></span>
            <span className="num">{Math.round(totals[i]).toLocaleString()}</span>
          </button>
        );
      })}
    </div>
  );
}
