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
import { C, heatColor, heatGradient, type Mode } from './tokens';
import ThemeToggle, { useTheme } from '@/components/ThemeToggle';
import type { SceneProps } from './Building3D';
import {
  RANGE, addDays, fetchAnomalies, fetchRoom, hourIndex, loadRange, mondayOf, rangeMonths, splitAnswer, weekSpan, ymd,
  type Answer, type TwinAnomaly, type TwinRoomDetail,
} from './twin';
import * as api from '@/lib/api';
import { DEFAULT_DATASET, currentDataset, siteAsset, withDatasetHref } from '@/lib/dataset';
import { dataKind, dataLabel, EU, PU, PU_NAME, T, useProfile } from '@/lib/terms';
import { boundedDate, buildingCode, moveHour } from '@/lib/navigation';
import type { AskResponse, HistoryItem } from '@/lib/types';
import Plan2D from './Plan2D';
import CampusPlan from './CampusPlan';
import { FREE_AT, campusOpacity } from './Building3D';
import type { CampusBuilding, CampusFile, CampusStatus } from './Campus';

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

const Building3D = dynamic(() => import('./Building3D'), { ssr: false, loading: () => <div className="itg-loading" role="status">3D 장면을 불러오는 중…</div> });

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
  // 현장 프로필: pnu는 지금 문구 그대로(IT관·호실·수업), 다른 현장은 프로필 용어와 도면 이름
  const prof = useProfile();
  const TM = prof.terms;
  const pnu = currentDataset() === DEFAULT_DATASET;
  const twin = pnu ? 'IT관' : (String(file?.meta.building ?? '') || prof.name);
  const roomSfx = pnu ? '호' : '';
  const [usage, setUsage] = useState<Usage | null>(null);
  const [apiAnoms, setApiAnoms] = useState<TwinAnomaly[] | null>(null); // null = API·스냅샷 모두 실패 → 자체 탐지
  const [snapshot, setSnapshot] = useState(false); // API 대신 배포 시점 스냅샷(/itgwan/anomalies.json)을 쓰는 중
  const [err, setErr] = useState('');
  const [norm, setNorm] = useState(1); // 첫 조회 주의 kW 상한을 유지해 주 이동 때 같은 색을 비교한다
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
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null);
  const [weekBusy, setWeekBusy] = useState(false);
  const weekLock = useRef(false);
  const [weekError, setWeekError] = useState<{ date: string; h: number } | null>(null);
  const [roomQuery, setRoomQuery] = useState('');
  const [roomError, setRoomError] = useState('');
  const [answerQuestion, setAnswerQuestion] = useState('');
  const entryHandled = useRef(false);
  const pendingRoom = useRef<string | null>(null);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const keyboardAction = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyboardAction.current(e);
    const outside = (e: PointerEvent) => {
      const menu = settingsRef.current;
      if (menu?.open && e.target instanceof Node && !menu.contains(e.target)) menu.open = false;
    };
    addEventListener('keydown', onKey); addEventListener('pointerdown', outside);
    return () => { removeEventListener('keydown', onKey); removeEventListener('pointerdown', outside); };
  }, []);
  const [webgl, setWebgl] = useState(true);
  const [canGL, setCanGL] = useState(true); // 이 브라우저가 WebGL을 쓸 수 있는지(2D/3D 전환 버튼 노출용)
  const theme = useTheme();
  const [levelsOpen, setLevelsOpen] = useState(true); // '층별 한눈에': 1280px 이하에서는 접어서 시작
  useEffect(() => { setLevelsOpen(window.innerWidth > 1280); }, []);
  const [answerNote, setAnswerNote] = useState(''); // 답이 화면을 어느 날짜·층으로 옮겼는지
  const [ai, setAi] = useState<'idle' | 'asking' | 'ok' | 'fail'>('idle'); // AI 질문 상태 = 실제 /ask 결과로만
  const [copied, setCopied] = useState('');
  const [waitingSeconds, setWaitingSeconds] = useState(0);
  useEffect(() => {
    if (file && usage && !asking) { setWaitingSeconds(0); return; }
    const started = Date.now();
    const timer = setInterval(() => setWaitingSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [file, usage, asking]);
  const hist = useRef<HistoryItem[]>([]);
  const pendingLead = useRef<UiAnomaly | null>(null); // 캠퍼스 버튼: IT관에 도착하면 이 이상으로 이동
  const goLeadRef = useRef<((a: UiAnomaly) => void) | null>(null);

  // ---- 첫 화면 서사: 캠퍼스(0) → IT관 하강(0.35) → 3/4 외관(0.7) → 대시보드(1). 페이지 스크롤 없음: IT관을 누르면 진행도가 시간에 따라 움직여 카메라를 이끈다 ----
  const [campus] = useState<CampusFile | null>(null); // /itgwan에는 캠퍼스 지도 없음(첫 화면 /에서)
  const [campusRetry, setCampusRetry] = useState(0);
  const [campusMetaState, setCampusMetaState] = useState<'loading' | 'ready' | 'failed'>('loading');
  // 캠퍼스 첫 화면 그래프: 캠퍼스 월별 전기(/meta campus_monthly) + 기준일 브리핑 1순위(/briefing, 배포 때 미리 계산됨)
  const [campusMonthly, setCampusMonthly] = useState<{ month: string; kwh: number }[]>([]);
  const [briefLead, setBriefLead] = useState<{ name: string; q: string; month: string; pct: number | null } | null>(null);
  const [campusMapFailed, setCampusMapFailed] = useState(false);
  const [campusData, setCampusData] = useState<Set<string>>(new Set());
  const campusNames = useRef<Map<string, string>>(new Map()); // 건물 번호 → 백엔드 건물 이름(질문용)
  const campusQs = useRef<Map<string, string>>(new Map()); // 건물 번호 → 브리핑이 준 질문(기간 포함, 주의 건물·후보만)
  // 캠퍼스 이상 강조 = 브리핑 campus_map의 '주의'(level warn) 건물. 태그가 아니라 건물 자체를 칠한다(Campus.tsx)
  const [campusAlerts, setCampusAlerts] = useState<Map<string, string>>(new Map());
  const campusStatus: CampusStatus = useMemo(() => ({ data: campusData, alerts: campusAlerts }), [campusData, campusAlerts]);
  const scroll = useRef(1); // /itgwan = IT관 3D만(캠퍼스 지도는 첫 화면 /에 있음) → 처음부터 IT관 단계
  const rootRef = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  // 답변 길이·화면 폭에 따라 달라지는 실제 하단 높이만큼 호실 패널의 자리를 비운다.
  useEffect(() => {
    const root = rootRef.current;
    const bottom = bottomRef.current;
    const legend = legendRef.current;
    if (!root || !bottom || !legend) return;
    const update = () => {
      root.style.setProperty('--controls-height', `${Math.ceil(bottom.getBoundingClientRect().height)}px`);
      root.style.setProperty('--legend-height', `${Math.ceil(legend.getBoundingClientRect().height)}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(bottom);
    observer.observe(legend);
    update();
    return () => observer.disconnect();
  }, [file, usage]);
  const [free, setFree] = useState(false);
  const rose = useRef<HTMLDivElement>(null); // 방위계(카메라 방위와 연동, 화면 표시 전용)
  useEffect(() => {
    setCampusMetaState('loading'); setCampusMapFailed(false);
    // 캠퍼스 지도(campus.json)는 첫 화면(/)의 지도 창이 그린다. 여기서는 IT관만
    apiGet<{ buildings?: { building_code?: string; building_id?: string; name?: string }[]; campus_monthly?: { month: string; kwh: number }[] }>('/meta').then((m) => {
      setCampusMonthly(m.campus_monthly ?? []);
      const bs = m.buildings || [];
      campusNames.current = new Map(bs.filter((b) => buildingCode(b)).map((b) => [buildingCode(b), String(b.name ?? '')]));
      setCampusData(new Set(bs.map(buildingCode).filter(Boolean)));
      setCampusMetaState('ready');
    }).catch(() => setCampusMetaState('failed'));
    campusQs.current = new Map();
    apiGet<AskResponse>('/briefing?userId=campus').then((b) => {
      const rows = b.widgets?.find((w) => w.type === 'campus_map')?.data ?? [];
      // 클릭 질문: 지도 주의 건물의 q, 브리핑 후보 행의 q(미리 계산된 문장이라 우선)
      const bar = b.widgets?.find((w) => w.type === 'bar' && w.y === 'excess_kwh')?.data ?? [];
      campusQs.current = new Map([...rows, ...bar].filter((r) => r.q && (r.building_code ?? r.code))
        .map((r) => [String(r.building_code ?? r.code), String(r.q)] as [string, string]));
      setCampusAlerts(new Map(rows.filter((r) => r.level === 'warn' || r.level === 'alert').map((r) => {
        const v = typeof r.value === 'number' ? r.value : null;
        return [String(r.building_code), `주의 · 예상 대비 ${v !== null ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : '증가'}`] as [string, string];
      })));
      const row = b.widgets?.find((w) => w.type === 'bar' && w.y === 'excess_kwh')?.data?.[0];
      if (!row?.q) return;
      const name = String(row.label);
      const map = rows.find((r) => (row.code ? String(r.building_code) === String(row.code) : String(r.name) === name));
      setBriefLead({ name, q: String(row.q), month: String(row.month ?? ''), pct: typeof map?.value === 'number' ? (map.value as number) : null });
    }).catch(() => setBriefLead(null));
  }, [campusRetry]);
  // 진행도 p(0 = 캠퍼스, 1 = IT관)를 화면에 반영한다. 페이지 스크롤은 없고, IT관 클릭·버튼이 p를 시간에 따라 움직인다(animateTo)
  const applyProgress = useCallback((p: number) => {
    scroll.current = p;
    const el = rootRef.current;
    if (el) {
      const cap = Math.min(1, Math.max(0, (p - 0.22) / 0.12)) * (1 - Math.min(1, Math.max(0, (p - 0.6) / 0.12)));
      el.style.setProperty('--cap', cap.toFixed(3));
      el.style.setProperty('--map', campusOpacity(p).toFixed(3));
      // 패널 등장: 캠퍼스가 사라지기 시작할 때(0.6)부터 끝(0.97)까지. 끝에서는 완전히 고정(1)
      const enter = p >= FREE_AT ? 1 : Math.min(1, Math.max(0, (p - 0.6) / 0.37));
      el.style.setProperty('--enter', enter.toFixed(3));
      el.classList.toggle('hud-off', enter < 0.02);
      el.classList.toggle('cmp-off', enter > 0.35); // 캠퍼스 단계 버튼·머리글은 패널이 들어오면 비켜 준다
    }
    setFree(p >= FREE_AT);
    document.body.style.cursor = '';
  }, []);
  const anim = useRef<number | null>(null);
  /** 진행도를 target까지 예전 스크롤 하강과 같은 길로 움직인다. 전체(0↔1) 약 3.2초, ease-in-out. 모션 줄이기 설정이면 바로 이동 */
  const animateTo = useCallback((target: number) => {
    if (anim.current != null) cancelAnimationFrame(anim.current);
    anim.current = null;
    const from = scroll.current;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || Math.abs(target - from) < 1e-3) { applyProgress(target); return; }
    const dur = 3200 * Math.abs(target - from);
    const t0 = performance.now();
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / dur);
      applyProgress(from + (target - from) * ease(t));
      anim.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    anim.current = requestAnimationFrame(step);
  }, [applyProgress]);
  useEffect(() => {
    applyProgress(scroll.current);
    const on = () => applyProgress(scroll.current);
    addEventListener('resize', on);
    return () => { removeEventListener('resize', on); if (anim.current != null) cancelAnimationFrame(anim.current); };
  }, [file, usage, applyProgress]);
  const skip = () => animateTo(1);
  // 캠퍼스로 돌아가면 IT관은 외관 첫 구도로 되돌려 둔다(다시 내려왔을 때 이어지게)
  useEffect(() => {
    if (free) {
      const a = pendingLead.current;
      pendingLead.current = null;
      if (a) goLeadRef.current?.(a);
      return;
    }
    stopDirect(); setPlaying(false); setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null); setFocus({ kind: 'ext', view: 'front' });
  }, [free]);
  // 캠퍼스 지도: IT관은 줌인, 다른 건물은 대시보드에서 그 건물 원인 조사(사용량 데이터가 있는 건물만)
  const pickCampus = (b: CampusBuilding) => {
    if (b.code === '102') { skip(); return; }
    if (!(b.code && campusData.has(b.code))) return;
    const name = campusNames.current.get(b.code) || b.name;
    if (!name) return;
    // 브리핑 후보·지도 주의 건물이면 브리핑과 같은 기간으로 조사(달 없이 물으면 지난주로 조사돼 이상이 안 보인다)
    const q = campusQs.current.get(b.code) || `${name} 왜 많이 썼어?`;
    location.href = withDatasetHref(`${BASE_PATH}/dashboard/?q=${encodeURIComponent(q)}`);
  };

  // 첫 화면: 대표 이상(API 첫 항목)의 주. 단 NEXT_PUBLIC_ITGWAN_DATA_URL 이 있으면 그 주. API가 안 되면 오프라인 가상.
  useEffect(() => {
    { const gl = hasWebGL(); setWebgl(gl); setCanGL(gl); }
    const rangeP = loadRange(); // 이상 목록과 함께 받아 두고, 첫 주를 고르기 전에 기다린다
    (async () => {
      const f = await loadFloors();
      setFile(f);
      // API가 안 되면 배포 시점 스냅샷으로 같은 이야기(같은 이상)를 보여 준다. 그것도 없을 때만 화면 자체 탐지
      const an = await fetchAnomalies().catch(async () => {
        const r = await fetch(siteAsset('anomalies.json'));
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
      await rangeP;
      if (!DATA_URL_SET && an?.[0]) {
        const sp = weekSpan(an[0].start);
        u = await loadWeek(sp.start, sp.days).catch(() => null);
      }
      if (!u) u = await loadRoomUsage(f.floors).catch(() => mockUsage(f.floors));
      setUsage(u);
      setNorm(maxRoomKw(u));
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
  // 찾기 예시: pnu는 310, 다른 현장은 첫 계량 방 번호
  const roomExample = pnu ? '310' : ([...idx.values()].find((x) => !NON_METERED.includes(x.room.type))?.room.label ?? '');
  useEffect(() => {
    if (!usage || !file || entryHandled.current) return;
    entryHandled.current = true;
    const room = new URLSearchParams(location.search).get('room');
    if (room || location.hash === '#it') {
      pendingRoom.current = room;
      requestAnimationFrame(() => applyProgress(1)); // 링크로 바로 들어오면 하강 없이 IT관
    }
  }, [usage, file]);
  useEffect(() => {
    if (!free || !pendingRoom.current) return;
    const room = [...idx.values()].find((x) => x.room.label === pendingRoom.current);
    pendingRoom.current = null;
    if (!room) { setRoomError(`해당 ${TM.subunit}을 찾지 못했습니다. ${TM.subunit} 번호를 확인해 주세요.`); return; }
    setMode('interior'); setExploded(true); setSelRoom(room.room.id); setSelFloor(room.floor); setFocus({ kind: 'room', id: room.room.id });
  }, [free, idx]);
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
        const unitLevel = a.metric === '예상 대비'; // 구역 = 동 현장(온실 칸 등): 백엔드가 % 와 기간 설명(story)을 준다
        const extra = unitLevel ? undefined : a.value - a.baseline;
        const mo = `${Number(a.month.slice(5))}월`;
        const detail = unitLevel ? a.story
          : `${a.story} · ${mo} 전체 ${fmt(a.value)} kWh (기준 학기 최고 달 ${fmt(a.baseline)} kWh) · ${mo} 전체 초과 +${fmt(extra!)} kWh`;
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

  // 방 상세(/twin/room): 고른 방 × 지금 날짜
  const curDate = usage ? ymd(dateAt(usage, hour)) : '';
  const [detail, setDetail] = useState<TwinRoomDetail | null>(null);
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'failed' | 'ready'>('idle');
  const [detailRetry, setDetailRetry] = useState(0);
  const cache = useRef(new Map<string, TwinRoomDetail>());
  const selLabel = selRoom ? idx.get(selRoom)?.room.label : undefined;
  useEffect(() => {
    if (!online || !selLabel || !curDate) { setDetail(null); setDetailState('idle'); return; }
    const k = `${selLabel}|${curDate}`;
    const hit = cache.current.get(k);
    if (hit) { setDetail(hit); setDetailState('ready'); return; }
    let live = true;
    setDetail(null); setDetailState('loading');
    fetchRoom(selLabel, curDate).then((d) => { cache.current.set(k, d); if (live) { setDetail(d); setDetailState('ready'); } }).catch(() => { if (live) { setDetail(null); setDetailState('failed'); } });
    return () => { live = false; };
  }, [online, selLabel, curDate, detailRetry]);

  // 주 이동: 그 날짜가 든 주를 /twin 으로 다시 읽고, 그 날 h시로
  const goDate = useCallback(async (date: string, h: number): Promise<boolean> => {
    if (!usage || weekLock.current) return false;
    const target = boundedDate(date, RANGE.min, RANGE.max);
    if (!target) return false;
    setPlaying(false);
    const sp = weekSpan(target);
    setWeekError(null);
    if (target >= ymd(usage.start) && target <= ymd(addHours(usage.start, usage.hours - 1))) {
      setHour(moveHour(hourIndex(usage.start, target, h), 0, usage.hours));
      return true;
    }
    // 내장 주 밖의 이상·AI 날짜도 실제 조회가 성공한 뒤에만 이동한다.
    weekLock.current = true;
    setWeekBusy(true);
    try {
      const u = await loadWeek(sp.start, sp.days);
      setUsage(u);
      setHour(moveHour(hourIndex(u.start, target, h), 0, u.hours));
      return true;
    } catch {
      setWeekError({ date: target, h });
      return false;
    } finally {
      weekLock.current = false;
      setWeekBusy(false);
    }
  }, [usage]);

  // 발표 오프닝 자동 연출(약 24초): 대표 이상의 주 낮 외관 → 해 지며 창빛(그 방만 밝음) → 그 방으로 줌 → 내부 분해·방 패널
  const [directing, setDirecting] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const directRun = useRef(0);
  const stopDirect = () => { directRun.current++; timers.current.forEach(clearTimeout); timers.current = []; setDirecting(false); };
  const startDirect = async () => {
    stopDirect();
    const runId = directRun.current;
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
      if (!(await goDate(lead.start, 9))) { stopDirect(); return; }
      if (runId !== directRun.current) return;
      k0 = -1; // goDate가 이미 맞춤
    } else setHour(k0);
    const at = (ms: number, f: () => void) => timers.current.push(setTimeout(f, ms));
    for (let i = 1; i <= 13; i++) at(900 * i, () => setHour((h) => (k0 < 0 ? h + 1 : k0 + i)));
    at(13000, () => setFocus({ kind: 'ext', view: 'zoom', room: target }));
    at(18000, () => { setMode('interior'); setExploded(true); setSelRoom(target); setSelFloor(info.floor); setFocus({ kind: 'room', id: target }); });
    at(24000, () => setDirecting(false));
  };
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  if (err) return <div className="itg-root"><div className="itg-loading" role="alert"><b>{twin} 데이터를 불러오지 못했습니다.</b><p>연결을 확인한 뒤 다시 시도해 주세요.</p><button className="itg-why" onClick={() => location.reload()}>다시 불러오기</button><a href={`${BASE_PATH}/dashboard/`}>대시보드로 가기</a></div></div>;
  if (!file || !usage) return <div className="itg-root"><div className="itg-loading" role="status" aria-busy="true"><div className="itg-loading-bars" aria-hidden="true"><i /><i /><i /></div><b>{twin}을 준비하고 있습니다</b><p>도면과 호실별 사용량을 불러오는 중 · {waitingSeconds}초</p>{waitingSeconds >= 6 && <small>첫 연결에는 시간이 걸릴 수 있습니다. 연결이 지연되면 저장된 가상 데이터를 확인합니다.</small>}<a href={`${BASE_PATH}/dashboard/`}>기준일 브리핑 보기 →</a></div></div>;

  const day = dayOf(usage, hour);
  const dowOf = (d: number) => (usage.start.getDay() + 6 + d) % 7; // 월=0
  const now = dateAt(usage, hour);
  const nowKw = buildingAt(usage, hour);
  const todayKwh = buildingDay(usage, day);
  const peak = peakHour(usage, day);

  // 방·층을 고르면 내부 보기로(외피 페이드 → 층 분해 → 방 히트맵)
  const pickRoom = (id: string) => {
    stopDirect(); setPlaying(false); setRoomError(''); setCopied('');
    const info = idx.get(id);
    if (!info) return;
    setMode('interior'); setExploded(true);
    setSelRoom(id); setSelFloor(info.floor); setFocus({ kind: 'room', id });
  };
  const pickFloor = (level: number | null) => {
    stopDirect(); setPlaying(false);
    setMode('interior'); if (level === null) setExploded(true);
    setSelRoom(null); setSelFloor(level); setFocus(level === null ? { kind: 'building' } : { kind: 'floor', level });
  };
  const exterior = (view: 'front' | 'rear' | 'corner') => {
    stopDirect(); setPlaying(false);
    setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null); setFocus({ kind: 'ext', view });
  };
  const goAnomaly = async (a: UiAnomaly) => {
    stopDirect(); setPlaying(false);
    const runId = directRun.current;
    if (a.local) setHour(a.local.hour);
    else if (a.start && !(await goDate(a.start, 14))) return;
    if (runId === directRun.current) pickRoom(a.room);
  };
  goLeadRef.current = (a) => { void goAnomaly(a); };
  const lead = anomalies[0];
  const goLead = () => { if (!lead) return; pendingLead.current = lead; skip(); };

  // 현장 확인 메모: 시설 담당자에게 그대로 붙여 넣을 텍스트(관측과 확인할 것을 분리, 원인은 단정하지 않음)
  const copyMemo = (floorLabel: string, roomLabel: string, roomName: string, a?: UiAnomaly) => {
    const lines = [
      `[${twin} 현장 확인 요청] ${roomLabel} ${roomName} (${floorLabel})`,
      a?.month && a.start
        ? `기간: ${a.start.slice(0, 4)}년 ${a.month} (그 달 사용량이 가장 큰 주 ${fmtDay(a.start)}–${fmtDay(addDays(a.start, 6))})`
        : `기간: ${curDate}`,
      `근거: ${rangeMonths()} 가상 데이터(팀 생성) 사후 분석`,
      `관측: ${a ? a.detail : `${curDate} 하루 ${fmt(dayTotal(usage, sel!.room.id, day), 1)} ${EU()}`}`,
      '확인할 것:',
      ...(pnu
        ? ['- 장비(PC·서버·실습 장비) 가동 기록', '- 수업 외 사용 신청(방학 특강·연구) 여부', '- 공조(냉난방)·조명 스케줄 설정']
        : prof.checks.map((c) => `- ${c}`)),
    ];
    const text = lines.join('\n');
    const done = () => { setCopied('복사됨 ✓'); setTimeout(() => setCopied(''), 2000); };
    const failed = () => { setCopied('복사 실패 · 다시 시도'); };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done, failed));
    else fallbackCopy(text, done, failed);
  };

  // ---- 질문: POST /ask → 답변 + focus(방·층·날짜)로 화면 이동. API가 안 되면 로컬 규칙 ----
  const ask = async (text: string) => {
    const s = text.trim();
    if (!s || asking || weekLock.current) return;
    setFailedQuestion(null);
    setQ(s); setAnswer(null); setAnswerQuestion(s); setAsking(true); setAi('asking'); stopDirect(); setPlaying(false);
    const runId = directRun.current;
    try {
      // IT관 화면에서 묻는 질문은 IT관 맥락('9층에서 가장 많이 쓰는 방?'이 캠퍼스 건물 순위로 가지 않게).
      // 다른 건물·캠퍼스를 직접 말한 질문은 그대로 보낸다.
      const scoped = pnu
        ? (/it관|캠퍼스|[가-힣]관(?:[^가-힣]|$)/i.test(s) ? s : `IT관(102동) ${s}`)
        : (s.includes(twin) ? s : `${twin} ${s}`);
      const res = (await api.ask(scoped, 'itgwan', hist.current)) as AskResponse & { focus?: AskFocus };
      setAi('ok');
      // 차단된 질문은 이력에 넣지 않는다(가드레일이 이력까지 검사해 뒤의 정상 질문도 막힌다)
      if (!res.blocked) hist.current = [...hist.current, { role: 'user' as const, content: s }, { role: 'assistant' as const, content: res.answer }].slice(-6);
      setAnswer(splitAnswer(res.answer || ''));
      const f = res.focus;
      setAnswerNote(f?.date ? `화면: ${f.date.replace(/-/g, '.')} 주${f.floor != null ? ` · ${f.floor === 0 ? 'B1' : `${f.floor}F`}` : ''}${f.room_id ? ` · ${f.room_id}${roomSfx}` : ''}로 이동` : '');
      if (runId !== directRun.current) return; // 대기 중 선택 해제·다른 방 이동을 했으면 화면을 빼앗지 않는다
      if (f?.date && !(await goDate(f.date, 14))) return;
      if (runId !== directRun.current) return;
      const rid = f?.room_id ? roomOf(String(f.room_id), f.floor) : null;
      if (rid) pickRoom(rid);
      else if (f?.floor != null) pickFloor(f.floor);
    } catch {
      setAi('fail');
      setFailedQuestion(s);
      setAnswerNote('');
      setAnswer({ ...splitAnswer(runId === directRun.current ? localAsk(s) : 'AI 응답을 받지 못했습니다. 현재 선택을 유지했습니다. 다시 시도해 주세요.'), offline: true });
    } finally {
      setAsking(false);
    }
  };
  const localAsk = (s: string): string => {
    const room = s.match(/(\d{3,4}(?:-\d)?)\s*호?/);
    const fl = s.match(/(지하\s*1|B1|\d{1,2})\s*층/i);
    const D = DOW[dowOf(day)];
    if (/가장|제일|최대|top|많이 쓰/i.test(s) && !room && fl) {
      // 층을 말했으면 그 층 안에서만 찾는다(전체 건물 최대 방으로 바꾸지 않는다)
      const level = /지하|B1/i.test(fl[1]) ? 0 : Number(fl[1]);
      const f = floors.find((x) => x.level === level);
      const top = f?.rooms.filter((r) => usage.rooms[r.id] && !NON_METERED.includes(r.type)).map((r) => ({ r, v: dayTotal(usage, r.id, day) })).sort((a, b) => b.v - a.v)[0];
      if (f && top) {
        pickRoom(top.r.id);
        return `${f.label} ${D}요일 가장 많이 쓴 방은 ${top.r.label} ${top.r.name} — 하루 ${fmt(top.v)} ${EU()} (화면 데이터 기준)`;
      }
    }
    if (/가장|제일|최대|top|많이 쓰/i.test(s) && !room && !fl) {
      const t = topRoom(floors, usage, day);
      const info = idx.get(t.id)!;
      pickRoom(t.id);
      return `${D}요일 가장 많이 쓴 방은 ${info.label} ${info.room.label} ${info.room.name} — 하루 ${fmt(t.kwh)} ${EU()} (${TM.unit} 전체의 ${fmt((t.kwh / todayKwh) * 100, 1)}%)`;
    }
    if (room && roomOf(room[1])) {
      const id = roomOf(room[1])!;
      const info = idx.get(id)!;
      pickRoom(id);
      const a = anomalies.find((x) => x.rooms.includes(id));
      const vt = vsType(floors, usage, id, day);
      return `${info.label} ${info.room.label} ${info.room.name}: ${D}요일 ${fmt(dayTotal(usage, id, day), 1)} ${EU()} — 같은 유형(${vt?.type}) 면적당 중앙값 대비 ${pctTxt(vt?.pct)}` + (a ? `\n- 이상: ${a.title}` : '');
    }
    if (fl) {
      const level = /지하|B1/i.test(fl[1]) ? 0 : Number(fl[1]);
      const f = floors.find((x) => x.level === level);
      if (f) {
        pickFloor(level);
        const top = f.rooms.filter((r) => usage.rooms[r.id]).map((r) => ({ r, v: dayTotal(usage, r.id, day) })).sort((a, b) => b.v - a.v)[0];
        const a = anomalies.find((x) => x.floor === level);
        return `${f.label} ${D}요일 ${fmt(floorDay(usage, f, day))} ${EU()}, 가장 많이 쓴 방 ${top?.r.label} ${top?.r.name}(${fmt(top?.v ?? 0)} ${EU()})` + (a ? `\n- 이상: ${a.title}` : '');
      }
    }
    if (/이상|문제|낭비|야간|주말/.test(s)) {
      if (anomalies[0]) void goAnomaly(anomalies[0]);
      return anomalies.length ? `이상 ${anomalies.length}건\n` + anomalies.slice(0, 3).map((a) => `- ${a.title}`).join('\n') : '이상 징후가 없어요.';
    }
    return '예: "9층", "310", "이상", "가장 많이 쓰는 방"';
  };

  const clearRoom = () => {
    if (!selRoom) return;
    stopDirect(); setSelRoom(null);
    setFocus(selFloor === null ? { kind: 'building' } : { kind: 'floor', level: selFloor });
  };
  keyboardAction.current = (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      const menu = rootRef.current?.querySelector<HTMLDetailsElement>('.itg-more[open]');
      if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
      else if (answer) setAnswer(null);
      else if (selRoom) clearRoom();
      else if (selFloor !== null) pickFloor(null);
      stopDirect(); setPlaying(false);
      return;
    }
    if (!free || weekBusy || asking || (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, button, a, summary, [contenteditable="true"]'))) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); stopDirect(); setPlaying(false);
    const direction = e.key === 'ArrowLeft' ? -1 : 1;
    if (e.shiftKey && online) void goDate(addDays(curDate, direction * 7), hourOf(hour));
    else if (!e.shiftKey) setHour((h) => moveHour(h, direction, usage.hours));
  };

  const labels = weekAnoms.map((a) => ({ room: a.room, text: a.extra != null && a.extra > 0 ? `◆ ${a.title.split(' · ')[0]} · ${a.month ? `${a.month} 전체 ` : ''}초과 ${fmt(a.extra)} ${EU()}` : a.title }));
  if (selRoom && !alertRooms.has(selRoom)) {
    const info = idx.get(selRoom)!;
    labels.push({ room: selRoom, text: `${info.room.label} ${info.room.name} · ${fmt(usage.rooms[selRoom]?.[hour] ?? 0, 1)} ${PU()}` });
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
    <div className={`itg-root ${free ? 'free' : 'story'}${answer ? ' answering' : ''}${asking ? ' asking' : ''}${selRoom ? ' room-open' : ''}`} ref={rootRef}>
      <div className="itg-canvas">
        {webgl ? (
          <Building3D floors={floors} usage={usage} hour={hour} norm={norm} exploded={exploded} shadows={shadows} bloom={bloom}
            selectedFloor={selFloor} selectedRoom={selRoom} alertRooms={alertRooms} labels={labels} focus={focus} onPickRoom={pickRoom} mode={mode} activeAlerts={activeAlerts} onClearSelection={clearRoom}
            scroll={scroll} campus={campus} campusStatus={campusStatus} overlay={overlay} onCampusPick={pickCampus}
            onAzimuth={(deg) => { if (rose.current) rose.current.style.transform = `rotate(${(-deg).toFixed(1)}deg)`; }} />
        ) : !free && campus ? (
          <CampusPlan campus={campus} status={campusStatus} onPick={pickCampus} />
        ) : (
          <Plan2D floors={floors} usage={usage} hour={hour} norm={norm} level={selFloor ?? anomalies[0]?.floor ?? 1}
            selected={selRoom} alerts={activeAlerts} marked={alertRooms} onPick={pickRoom} onClearSelection={clearRoom} />
        )}
      </div>

      <header className="itg-top" inert={!free}>
        <div className="itg-brand">
          <b>{pnu ? '부산대학교 IT관' : twin}</b>
          <span>{pnu ? '102동 · 지하 1층–지상 10층 · 13,161 m²' : `${prof.name} · ${floors.length}층 · ${idx.size}${TM.subunit}`}</span>
        </div>
        <div className="itg-week" aria-label="주 이동">
          <button onClick={() => { stopDirect(); void goDate(addDays(mondayOf(weekStart), -7), hourOf(hour)); }} disabled={!online || weekBusy || weekStart <= RANGE.min} aria-label="이전 주">
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M11 2L4 8l7 6z" /></svg>
          </button>
          <label>
            <span>{fmtDay(weekStart)} – {fmtDay(weekEnd)}</span>
            <input type="date" min={online ? RANGE.min : weekStart} max={online ? RANGE.max : weekEnd} value={curDate} disabled={weekBusy}
              onChange={(e) => { if (e.target.value) { stopDirect(); void goDate(e.target.value, hourOf(hour)); } }} aria-label="날짜 선택" />
          </label>
          <button onClick={() => { stopDirect(); void goDate(addDays(mondayOf(weekStart), 7), hourOf(hour)); }} disabled={!online || weekBusy || weekEnd >= RANGE.max} aria-label="다음 주">
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor"><path d="M5 2l7 6-7 6z" /></svg>
          </button>
          {weekBusy && <small role="status">선택한 주를 불러오는 중…</small>}
        </div>
        <div className="itg-top-r">
          <a className="itg-link itg-back" href={withDatasetHref(`${BASE_PATH}/`)}>← {TM.site} 지도</a>
          <span className="itg-badge" title={currentDataset() === DEFAULT_DATASET ? usage.label : dataLabel()}>{online ? (currentDataset() === DEFAULT_DATASET ? (usage.label ? shortLabel(usage.label) : '가상 데이터 · 팀 생성') : dataKind()) : '오프라인 가상'}</span>
          <ThemeToggle className="itg-link" />
          <a className="itg-link" href={withDatasetHref(`${BASE_PATH}/dashboard/`)}>대시보드 →</a>
        </div>
      </header>

      <aside className="itg-left" inert={!free}>
        {/* 계측 텍스트 블록: 실제 값만(가짜 지표 없음) */}
        <section className="itg-card hud-sys">
          <p className="big"><span>{ymd(now).slice(5).replace('-', '.')}({DOW[dowOf(day)]}) {hourOf(hour)}–{hourOf(hour) + 1}시 {T().unit === '건물' ? '평균' : '사용량'}</span><b>{fmt(nowKw)}</b><i>{PU()}</i></p>
          <DaySpark usage={usage} day={day} hour={hour} />
          <p>하루 <b>{fmt(todayKwh)} {EU()}</b> · 최대 <b>{hourOf(peak.k)}시 {fmt(peak.kw)} {PU()}</b></p>
          <p className="hud-status" title={`이상 목록: ${apiAnoms ? (snapshot ? '저장본' : '서버 조회') : '화면 계산'} · AI 질문: ${{ idle: '질문 전', asking: '분석 중', ok: '응답 완료', fail: '연결 실패' }[ai]}`}>
            {currentDataset() === DEFAULT_DATASET ? '가상 데이터 · 호실은 전기만' : dataKind()} · {online ? `${rangeMonths()} 사후 분석` : <b className="warn">화면 내장 주</b>}
            {' · '}<b className={apiAnoms && !snapshot ? 'ok' : 'warn'}>{apiAnoms ? (snapshot ? '저장본' : '서버 조회') : '화면 계산'}</b>
            {' · '}AI <b className={ai === 'ok' ? 'ok' : ai === 'fail' ? 'warn' : ''}>{{ idle: '대기', asking: '분석 중', ok: '응답', fail: '실패' }[ai]}</b></p>
          {!online && <p>내장된 {fmtDay(weekStart)}–{fmtDay(weekEnd)}만 조회할 수 있습니다.</p>}
          <form className="itg-room-find" onSubmit={(e) => {
            e.preventDefault();
            const id = roomOf(roomQuery.trim().replace(new RegExp(`(호|${TM.subunit})$`), ''));
            if (id) pickRoom(id); else setRoomError(`${TM.subunit} 번호를 확인해 주세요. 예: ${roomExample}`);
          }}>
            <label htmlFor="room-find">{TM.subunit} 찾기</label>
            <input id="room-find" list="room-options" onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} value={roomQuery} placeholder={`예: ${roomExample}`} onChange={(e) => { setRoomQuery(e.target.value); setRoomError(''); }} aria-invalid={!!roomError} aria-describedby={roomError ? 'room-error' : undefined} />
            <datalist id="room-options">{[...idx.values()].filter((x) => !NON_METERED.includes(x.room.type)).map((x) => <option key={x.room.id} value={x.room.label}>{x.room.name}</option>)}</datalist>
            <button type="submit">찾기</button>
          </form>
          {roomError && <p id="room-error" role="alert">{roomError}</p>}
        </section>
        <section className="itg-card">
          <h3>이상 후보 {anomalies.length}건</h3>
          <div className="itg-alerts">
            {anomalies.length === 0 && <p className="itg-empty">이 기간에 확인된 이상 후보가 없습니다. 층을 선택해 사용량을 살펴보세요.</p>}
            {anomalies.map((a) => (
              <button key={a.key} className={`itg-alert ${alertRooms.has(a.room) ? '' : 'off'}`} onClick={() => goAnomaly(a)} disabled={weekBusy} title={a.detail} aria-label={`${a.title} 조사`}>
                <i className="dot" />
                <span><b>{a.title}</b><small>{a.month && a.extra !== undefined ? `${a.month} 초과 +${fmt(a.extra)} kWh (학기 최고 달 대비)` : a.detail}</small></span>
              </button>
            ))}
          </div>
        </section>
        <details className="itg-card itg-levels-card" open={levelsOpen} onToggle={(e) => setLevelsOpen((e.target as HTMLDetailsElement).open)}>
          <summary><h3>층별 사용량 <small>{DOW[dowOf(day)]}요일 {EU()}</small></h3></summary>
          <LevelMap floors={floors} usage={usage} day={day} hour={hour} norm={norm} alert={activeAlerts} sel={selFloor} onPick={pickFloor} mode={theme} />
        </details>
      </aside>

      <nav className="itg-floors" aria-label="층 선택" inert={!free}>
        <button className={selFloor === null ? 'on' : ''} aria-pressed={selFloor === null} onClick={() => pickFloor(null)}>전체</button>
        {[...floors].reverse().map((f) => (
          <button key={f.level} className={selFloor === f.level ? 'on' : ''} aria-pressed={selFloor === f.level} onClick={() => pickFloor(f.level)}>
            {f.label}{weekAnoms.some((a) => a.floor === f.level) && <i className="dot" />}
          </button>
        ))}
      </nav>

      {sel && (
        <aside className="itg-room" aria-label={`선택한 ${TM.subunit}`} inert={!free}>
          <div className="itg-room-h">
            <span>{twin} / {sel.label} / {sel.room.use || sel.room.type}</span>
            <button aria-label={`${TM.subunit} 선택 해제 (Esc)`} onClick={clearRoom}>×</button>
          </div>
          <h2>{sel.room.label} {sel.room.name}</h2>
          {/* 결론 1줄 → 꺾은선 → 확인할 것 1줄 → 버튼. 긴 설명·나머지 수치는 접는다 */}
          <p className={`itg-head ${selAnom ? 'alert' : ''}`}>
            {selAnom && selAnom.month && selAnom.extra !== undefined
              ? <>◆ {selAnom.month} 초과 <b>+{fmt(selAnom.extra ?? 0)} {EU()}</b></>
              : detail && detail.room_id === sel.room.label && detail.date === curDate
                ? <>{fmtDay(curDate)} 하루 <b>{fmt(detail.summary.day_kwh, 1)} kWh</b> · 평소 대비 {pctTxt(detail.summary.vs_usual_pct)}</>
                : <>{fmtDay(curDate)} 하루 <b>{fmt(dayTotal(usage, sel.room.id, day), 1)} {EU()}</b></>}
          </p>
          <p className="itg-check">확인할 것: {pnu ? (selAnom ? '방학 중 사용 승인·장비 가동 기록' : '평소와 다른 시간대 사용 여부') : prof.checks.join(' · ')}</p>
          {/* 버튼은 결론 바로 아래(1280×720에서도 스크롤 없이 보이게), 그래프는 그 아래 */}
          <div className="itg-room-actions">
            {/* 선택 날짜를 질문에 넣는다(날짜를 바꾼 뒤 물어도 그 날을 설명) */}
            <button className="itg-why" onClick={() => ask(`${twin} ${sel.room.label}${roomSfx} ${curDate} 왜 그래?`)} disabled={asking || weekBusy}>
              {asking ? '조사 중…' : `${sel.room.label}${roomSfx} 원인 후보 조사`}
            </button>
            <button className="itg-memo" onClick={() => copyMemo(sel.label, sel.room.label, sel.room.name, selAnom)}>{copied || '현장 확인 메모 복사'}</button>
          </div>
          {detailState === 'loading' && <p role="status" className="itg-sub">상세를 불러오는 중…</p>}
          {detailState === 'failed' && <p role="status" className="itg-sub">상세 조회 실패 <button className="itg-retry" onClick={() => setDetailRetry((n) => n + 1)}>다시</button></p>}
          {detail && detail.room_id === sel.room.label && detail.date === curDate ? (
            <RoomDetail d={detail} hour={hourOf(hour)} note={selAnom?.detail} />
          ) : (
            <LocalRoom usage={usage} floors={floors} id={sel.room.id} day={day} hour={hour} norm={norm} dow={DOW[dowOf(day)]} hideUsual={!!selAnom} />
          )}
        </aside>
      )}

      <footer className="itg-bottom" ref={bottomRef} inert={!free}>
        <div className="itg-help">{webgl ? '드래그: 회전 · ' : ''}← →: 1시간 · Shift + ← →: 1주 · Esc: 닫기</div>
        {weekError && <div className="itg-ask-status" role="alert">{fmtDay(weekError.date)} 주를 불러오지 못했습니다. 현재 날짜는 유지됩니다. <button className="itg-retry" disabled={weekBusy} onClick={() => goDate(weekError.date, weekError.h)}>주 다시 불러오기</button></div>}
        <div className="itg-time">
          <button className="itg-play" disabled={weekBusy} onClick={() => { stopDirect(); setPlaying((p) => !p); }} aria-label={playing ? '일시정지' : '재생'}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor">
              {playing ? <><rect x="3" y="2" width="3.5" height="12" /><rect x="9.5" y="2" width="3.5" height="12" /></> : <path d="M4 2l10 6-10 6z" />}
            </svg>
          </button>
          <div className="itg-track">
            <input type="range" min={0} max={usage.hours - 1} value={hour} disabled={weekBusy} aria-valuetext={`${curDate.replace(/-/g, '.')} ${hourOf(hour)}시`} onChange={(e) => { stopDirect(); setPlaying(false); setHour(Number(e.target.value)); }} aria-label="시각" />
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
            <details className="itg-more" ref={settingsRef}>
              <summary>보기 설정</summary>
              <div className="itg-more-menu">
                <button className={`itg-direct ${directing ? 'on' : ''}`} onClick={() => (directing ? stopDirect() : startDirect())}>
                  {directing ? '연출 정지' : '자동 연출'}
                </button>
                {webgl && <button className={mode === 'exterior' && (focus as { view?: string }).view === 'rear' ? 'on' : ''} onClick={() => exterior('rear')}>뒤(필로티)</button>}
                {webgl && mode === 'interior' && <button className={exploded ? 'on' : ''} onClick={() => setExploded((v) => !v)}>층 분해</button>}
                {webgl && <button className={bloom ? 'on' : ''} onClick={() => setBloom((v) => !v)}>발광</button>}
                {webgl && <button className={shadows ? 'on' : ''} onClick={() => setShadows((v) => !v)}>그림자</button>}
                {canGL && <button className={!webgl ? 'on' : ''} aria-pressed={!webgl} onClick={() => setWebgl((v) => !v)}>{webgl ? '2D 평면으로 보기' : '3D로 보기'}</button>}
              </div>
            </details>
          </div>
        </div>
        <form className="itg-ask" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={pnu ? '예: 310호 왜 그래? · 가장 많이 쓰는 방' : `예: ${roomExample} 왜 그래? · 가장 많이 쓰는 ${TM.subunit}`} onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} aria-label={`${twin} 자유 질문`} />
          <button type="submit" disabled={asking || weekBusy || !q.trim()}>{asking ? '분석 중' : '질문하기'}</button>
        </form>
        {asking && <div className="itg-ask-status" role="status">AI 응답 대기 · {waitingSeconds}초{waitingSeconds >= 8 ? ' · 첫 연결에는 서버 준비 시간이 필요할 수 있습니다.' : ''}</div>}
        {answer && (
          <div className="itg-answer" aria-live="polite">
            <small>질문: {answerQuestion}</small>
            <b>{answer.head}</b>
            {answer.points.length > 0 && <ul>{answer.points.map((p) => <li key={p}>{p}</li>)}</ul>}
            {(answer.basis || answer.offline) && <small>{answer.offline ? 'AI 연결 실패 · 화면 데이터와 안내만 표시합니다.' : `기준: ${answer.basis}`}</small>}
            {answerNote && !answer.offline && <small className="itg-moved">{answerNote}</small>}
            {answer.offline && failedQuestion && <button className="itg-retry" disabled={asking} onClick={() => ask(failedQuestion)}>AI 분석 다시 시도</button>}
            <button className="x" aria-label="답변 닫기" onClick={() => setAnswer(null)}>×</button>
          </div>
        )}
      </footer>

      {/* 사용량 색 범례: 방별 kW, 0 ~ 색 기준값(상위 2% kW) + 이상 */}
      <div className="itg-legend hud-scale" ref={legendRef}>
        <i className="bar" style={{ background: heatGradient(theme) }} />
        <div className="ticks">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => <span key={t} style={{ left: `${t * 100}%` }}>{fmt(norm * t, norm < 10 ? 1 : 0)}{t === 1 ? '+' : ''}</span>)}
        </div>
        <div className="keys"><span className="k-al">◆ 이상 후보</span><span className="k-sel">□ 선택</span><small>{TM.subunit}별 {PU_NAME()} ({PU()})</small></div>
      </div>

      {/* 방위계: 바깥 링은 회전, 안쪽 방위는 카메라 방위를 따라 돈다 */}
      <div className="hud-compass" aria-hidden="true">
        <i className="spin" />
        <div className="rose" ref={rose}><b className="dir-n">N</b><b className="dir-e">E</b><b className="dir-s">S</b><b className="dir-w">W</b><i className="needle" /></div>
      </div>

      {/* 캠퍼스 단계 겹침: 배지·툴팁(Campus가 직접 그림), IT관 캡션, 출처, 건너뛰기 */}
      <div className="cmp-overlay" ref={overlay}><div className="cmp-tip" /></div>
      {!free && (
        <header className="cmp-head">
          <div><b>부산대학교 캠퍼스 에너지</b><span>IT관(102) 클릭: 안으로 이동 · 다른 건물 클릭: 원인 조사</span>
            {campusMetaState === 'loading' && <p className="cmp-status" role="status">건물 목록 연결 중…</p>}
            {(campusMetaState === 'failed' || campusMapFailed) && <p className="cmp-status" role="status">{campusMapFailed ? '캠퍼스 지도' : '건물 목록'}를 불러오지 못했습니다. <button onClick={() => setCampusRetry((n) => n + 1)}>다시 불러오기</button></p>}
          </div>
          <div className="cmp-head-r">
            <span className="itg-badge" title={dataLabel()}>{currentDataset() === DEFAULT_DATASET ? '가상 데이터' : dataKind()} · 실시간 계량 아님</span>
            <ThemeToggle className="itg-link" />
            <a className="itg-link" href={withDatasetHref(`${BASE_PATH}/dashboard/`)}>기준일 브리핑 →</a>
          </div>
        </header>
      )}
      {!free && campusMonthly.length > 1 && (
        <CampusTrend data={campusMonthly} lead={briefLead} onLead={() => { if (briefLead) location.href = withDatasetHref(`${BASE_PATH}/dashboard/?q=${encodeURIComponent(briefLead.q)}`); }} />
      )}
      <div className="cmp-caption" aria-hidden={free}><span className="cmp-badge me">102</span><b>IT관</b></div>
      <p className="cmp-credit">{campus?.source ?? '© OpenStreetMap contributors · 건물 번호: 부산대학교 캠퍼스맵'}</p>
      {!free && <button className="cmp-skip" onClick={skip}>IT관으로 바로 가기</button>}
      {!free && lead && (
        // '먼저 확인'은 하나(브리핑 1순위, 좌상단 카드). IT관 호실은 '사례'로 구분
        <button className="cmp-cta case" onClick={goLead}>
          IT관 사례 · {idx.get(lead.room)?.room.label}호 {(lead.title.split(' · ')[1] ?? '').replace(/\s*[+−-][\d,.]+%$/, '')}
        </button>
      )}
    </div>
    </>
  );
}

/** 계측 블록: 그날 IT관 24시간 합계 kW 미니 꺾은선(있는 usage 데이터만, 새 API 없음). 지금 시각 = 점 */
function DaySpark({ usage, day, hour }: { usage: Usage; day: number; hour: number }) {
  const kws = Array.from({ length: 24 }, (_, h) => buildingAt(usage, Math.min(usage.hours - 1, day * 24 + h)));
  const hi = Math.max(1e-6, ...kws), lo = Math.min(...kws);
  const X = (h: number) => 2 + (h * 236) / 23;
  const Y = (v: number) => 34 - ((v - lo) / Math.max(1e-6, hi - lo)) * 30;
  const cur = hour - day * 24;
  return (
    <svg className="itg-spark" viewBox="0 0 240 38" role="img" aria-label={`그날 24시간 ${currentDataset() === DEFAULT_DATASET ? 'IT관' : T().unit} 전력: ${fmt(lo)}~${fmt(hi)} ${PU()}`}>
      <path d={kws.map((v, h) => `${h ? 'L' : 'M'}${X(h).toFixed(1)},${Y(v).toFixed(1)}`).join('')} fill="none" style={{ stroke: 'var(--hud-accent)' }} strokeWidth={1.6} />
      {cur >= 0 && cur < 24 && <circle cx={X(cur)} cy={Y(kws[cur])} r={3} style={{ fill: 'var(--hud-mark)' }} />}
    </svg>
  );
}

/** 캠퍼스 첫 화면 카드: 월별 캠퍼스 전기 꺾은선(가상) + 기준일 브리핑 1순위. 글 최소, 그래프 우선 */
function CampusTrend({ data, lead, onLead }: { data: { month: string; kwh: number }[]; lead: { name: string; q: string; month: string; pct: number | null } | null; onLead: () => void }) {
  const W = 300, H = 96, PX = 8, PY = 10;
  const vs = data.map((d) => d.kwh);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  const X = (i: number) => PX + (i * (W - 2 * PX)) / (data.length - 1);
  const Y = (v: number) => H - PY - ((v - lo) / Math.max(1, hi - lo)) * (H - 2 * PY);
  const path = data.map((d, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(d.kwh).toFixed(1)}`).join(' ');
  const li = lead ? data.findIndex((d) => d.month === lead.month) : -1;
  const mo = (m: string) => `${Number(m.slice(5))}월`;
  return (
    <section className="cmp-trend hud" aria-label="캠퍼스 월별 전기 사용량">
      <h3>{T().site} 전기 · 월별 <small>가상 · {mo(data[0].month)}–{mo(data[data.length - 1].month)}</small></h3>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label={`최고 ${mo(data[vs.indexOf(hi)].month)} ${Math.round(hi / 1000).toLocaleString('ko-KR')} MWh`}>
        <path d={path} fill="none" stroke="var(--hud-accent)" strokeWidth="2" />
        {li >= 0 && <circle cx={X(li)} cy={Y(data[li].kwh)} r="4.5" fill="var(--hud-alert)" />}
      </svg>
      <div className="cmp-trend-axis num"><span>{mo(data[0].month)}</span><span>{Math.round(lo / 1000).toLocaleString('ko-KR')}–{Math.round(hi / 1000).toLocaleString('ko-KR')} MWh</span><span>{mo(data[data.length - 1].month)}</span></div>
      {lead && (
        <button className="cmp-trend-lead" onClick={onLead}>
          ◆ 먼저 확인: {lead.name} {lead.month ? mo(lead.month) : ''}{lead.pct !== null ? ` ${lead.pct > 0 ? '+' : ''}${lead.pct.toFixed(1)}%` : ''} →
        </button>
      )}
    </section>
  );
}

const addHours = (d: Date, h: number) => new Date(d.getTime() + h * 3600e3);
function fallbackCopy(text: string, done: () => void, failed: () => void) {
  const t = document.createElement('textarea');
  t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
  document.body.appendChild(t); t.select();
  try { if (document.execCommand('copy')) done(); else failed(); } catch { failed(); } finally { t.remove(); }
}
const fmtDay = (s: string) => (s ? `${s.slice(5, 7)}.${s.slice(8, 10)}` : '');
const shortLabel = (s: string) => s.replace(/\s*\(.*\)\s*$/, '') + ' · 팀 생성';

/** /twin/room 상세: KPI 4개 + 24시간 실제(실선)·평소(점선) + 이 달 맥락 */
function RoomDetail({ d, hour, note }: { d: TwinRoomDetail; hour: number; note?: string }) {
  const s = d.summary;
  const m = d.month;
  const max = Math.max(1e-6, ...d.hourly.flatMap((x) => [x.kwh, x.usual_kwh]));
  const X = (h: number) => 30 + h * (206 / 23); // 왼쪽 26px = Y축 눈금
  const Y = (v: number) => 112 - (v / max) * 102; // 높이 120 (발표 화면에서 읽히게)
  const line = (k: 'kwh' | 'usual_kwh') => d.hourly.map((x, i) => `${i ? 'L' : 'M'}${X(x.hour).toFixed(1)},${Y(x[k]).toFixed(1)}`).join('');
  const mMax = m ? Math.max(m.kwh, m.term_max_kwh, m.peers_median_kwh, 1e-6) : 1;
  const mon = (v: string | number) => `${Number(String(v).slice(-2))}월`;
  return (
    <>
      <svg className="itg-line" viewBox="0 0 240 120" role="img" aria-label="24시간 실제와 평소">
        {[0, 0.5, 1].map((t) => (
          <g key={t}>
            <line x1={28} x2={238} y1={Y(max * t)} y2={Y(max * t)} style={{ stroke: 'var(--hud-sub)' }} strokeOpacity={0.25} />
            <text x={25} y={Y(max * t) + 3} textAnchor="end" fontSize={9} style={{ fill: 'var(--hud-sub)' }}>{fmt(max * t, max < 10 ? 1 : 0)}</text>
          </g>
        ))}
        <line x1={X(hour)} x2={X(hour)} y1={4} y2={114} style={{ stroke: 'var(--hud-mark)' }} strokeOpacity={0.7} />
        <path d={line('usual_kwh')} fill="none" style={{ stroke: 'var(--hud-sub)' }} strokeWidth={1.2} strokeDasharray="3 3" />
        <path d={line('kwh')} fill="none" style={{ stroke: 'var(--hud-accent)' }} strokeWidth={1.8} />
      </svg>
      <div className="itg-bars-x" style={{ paddingLeft: '12.5%' }}><span>0시</span><span>6</span><span>12</span><span>18</span><span>23시</span></div>
      <div className="itg-line-key"><i className="solid" />실제 <i className="dash" />평소 · {fmtDay(d.date)} kWh/시간</div>
      {m && (
        <div className="itg-month">
          {[
            { k: `${mon(m.month)} 전체`, v: m.kwh, hot: true },
            { k: `학기 최고 달 (${mon(m.term_max_month)})`, v: m.term_max_kwh },
            { k: `같은 용도 중앙값`, v: m.peers_median_kwh },
          ].map((r) => (
            <div key={r.k} className="row">
              <span>{r.k}</span>
              <i style={{ width: `${(r.v / mMax) * 100}%`, background: r.hot && note ? C.alert : 'var(--hud-accent)', opacity: r.hot ? 1 : 0.7 }} />
              <b>{fmt(r.v)} kWh</b>
            </div>
          ))}
        </div>
      )}
      <details className="itg-more-facts">
        <summary>수치·근거 자세히</summary>
        <div className="itg-kpi4">
          <div><span>하루 합계 ({fmtDay(d.date)})</span><b>{fmt(s.day_kwh, 1)}<i>kWh</i></b></div>
          <div><span>평소 대비</span><b className={(s.vs_usual_pct ?? 0) > 20 ? 'up' : ''}>{pctTxt(s.vs_usual_pct)}</b><small>평소 {fmt(s.usual_kwh, 1)} kWh</small></div>
          {m && <div><span>{mon(m.month)} 전체 vs 학기 최고 달</span><b className={m.vs_term_max_pct > 0 ? 'up' : ''}>{pctTxt(m.vs_term_max_pct)}</b><small>{mon(m.month)} vs {mon(m.term_max_month)}</small></div>}
          <div><span>{T().occupied} 시간</span><b>{fmt(s.class_hours ?? 0)}<i>시간</i></b><small>{[s.term, s.day_type].filter(Boolean).join(' · ')}{m ? ` · 이 달 ${fmt(m.class_hours)}시간` : ''}</small></div>
        </div>
        {note && <p className="itg-warn">{note}</p>}
        <small className="itg-area">{d.label ?? dataKind()} · {rangeMonths()} 사후 분석{m?.peers_use ? ` · 같은 용도 = ${m.peers_use} ${m.peers_n ?? ''}곳` : ''}</small>
      </details>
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
        <div><span>선택 시간 {PU_NAME()}</span><b>{fmt(usage.rooms[id]?.[hour] ?? 0, 1)}<i>{PU()}</i></b></div>
        <div><span>{dow}요일 합계</span><b>{fmt(v.today, 1)}<i>{EU()}</i></b></div>
      </div>
      {t && <div className="itg-vs">같은 유형({t.type} {t.n}곳) 면적당 중앙값 대비 <b className={t.pct > 50 ? 'up' : ''}>{pctTxt(t.pct)}</b></div>}
      {!hideUsual && <div className="itg-vs">평소 같은 요일 대비 <b className={v.pct > 20 ? 'up' : ''}>{pctTxt(v.pct)}</b> <small>(평소 {fmt(v.usual, 1)} {EU()})</small></div>}
      <svg className="itg-bars" viewBox="0 0 240 70" role="img" aria-label="24시간 사용량">
        {row.map((x, h) => <rect key={h} x={h * 10} y={66 - (x / max) * 60} width={8} height={Math.max(1, (x / max) * 60)} style={{ fill: 'var(--hud-accent)' }} fillOpacity={h === hourOf(hour) ? 1 : 0.65} />)}
      </svg>
      <div className="itg-bars-x"><span>0시</span><span>6</span><span>12</span><span>18</span><span>23시</span></div>
    </>
  );
}

function LevelMap({ floors, usage, day, hour, norm, alert, sel, onPick, mode = 'dark' }: {
  floors: Floor[]; usage: Usage; day: number; hour: number; norm: number; alert: Set<string>; sel: number | null; onPick: (l: number) => void; mode?: Mode;
}) {
  const totals = floors.map((f) => floorDay(usage, f, day));
  const max = Math.max(1, ...totals);
  return (
    <div className="itg-levels">
      {[...floors].reverse().map((f) => {
        const i = floors.indexOf(f);
        const rooms = f.rooms.filter((r) => !NON_METERED.includes(r.type) && r.type !== 'EV' && r.type !== '화장실');
        return (
          <button key={f.level} className={`row ${sel === f.level ? 'on' : ''}`} aria-pressed={sel === f.level} onClick={() => onPick(f.level)}>
            <span className="lv">{f.label}</span>
            <span className="cells">
              {rooms.slice(0, 22).map((r) => (
                <i key={r.id} style={{ background: alert.has(r.id) ? C.alert : heatColor((usage.rooms[r.id]?.[hour] ?? 0) / norm, mode) }} title={`${r.label} ${r.name}`} />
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
