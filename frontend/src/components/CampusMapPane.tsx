'use client';
// 첫 화면 왼쪽 창: 부산대 캠퍼스 3D 지도(IT관 포함). 건물 = 예상 대비 사용량 색(파랑→노랑→빨강), 클릭 = 그 건물 간략 카드(대시보드가 그림).
// 조작: 드래그 회전 · 휠 확대/축소 · 오른쪽 드래그 이동 + 버튼(전체 화면, 확대, 축소, 왼쪽/오른쪽 회전, 처음 위치).
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { CameraControls } from '@react-three/drei';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import Campus, { campusFrame, campusToWorld, type CampusBuilding, type CampusFile, type CampusStatus } from '@/itgwan/Campus';
import { useScene } from '@/itgwan/sceneTheme';
import { loadFloors, loadRoomUsage, mockUsage, type Floor, type Usage } from '@/itgwan/data';
import { maxRoomKw } from '@/itgwan/analysis';
import { HEAT_GRADIENT, PCT_RANGE, pctColor } from '@/lib/campus-status';
import { alertAt, DETAIL_CODES, DetailHud, useDetailData } from './ItgwanDetail';

// IT관 내부(층·방)는 "3D 자세히 보기"를 열 때만 불러온다
const Interior = lazy(() => import('@/itgwan/Building3D').then((m) => ({ default: m.Interior })));
const NO_SET = new Set<string>();

/** 불투명도 ref를 목표값으로 부드럽게 옮긴다(자세히 보기: 다른 건물·IT관 외관이 서서히 사라짐) */
function Fader({ pairs }: { pairs: [React.MutableRefObject<number>, React.MutableRefObject<number>][] }) {
  useFrame((_, dt) => { for (const [v, want] of pairs) v.current += (want.current - v.current) * Math.min(1, dt * 3); });
  return null;
}
import { currentDataset, DEFAULT_DATASET, siteAsset } from '@/lib/dataset';

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';
import { useProfile } from '@/lib/terms';


/** value = 예상 대비 %, rel = 그 기간 캠퍼스 중앙값보다 몇 %p 더 썼나(백엔드가 줌. 색은 rel 우선) */
export interface MapRow { building_code?: unknown; name?: unknown; value?: unknown; rel?: unknown; level?: unknown }

/** 정문 위치(campus.json 좌표, m): 동쪽 진입 도로(tertiary)가 넉넉한터로 들어오는 곳 */
export const MAIN_GATE: [number, number] = [150, 95];

/** 처음 구도: 정문이 화면 아래에 오도록 정문 쪽에서 캠퍼스 안쪽을 비스듬히 내려다본다. 캠퍼스 전체가 창에 들어오게 거리를 맞춤 */
function homeView(campus: CampusFile, aspect: number, bare = false) {
  const f = campusFrame(campus);
  const gate = campusToWorld(MAIN_GATE[0], MAIN_GATE[1], 0);
  const dir = f.center.clone().sub(gate).setY(0).normalize(); // 화면 위쪽 = 정문 → 캠퍼스 안쪽
  const side = new THREE.Vector3(-dir.z, 0, dir.x);
  const [x0, y0, x1, y1] = campus.bounds;
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => campusToWorld(x, y).sub(f.center));
  const along = Math.max(...pts.map((p) => p.dot(dir))) - Math.min(...pts.map((p) => p.dot(dir)));
  const across = Math.max(...pts.map((p) => p.dot(side))) - Math.min(...pts.map((p) => p.dot(side)));
  const d = Math.max(along / 0.72, across / (0.72 * Math.max(0.6, aspect))) * (bare ? 0.95 : 0.8);
  // 화면 전체 배경(bare): 아래 가운데 분석 패널을 피해 지도를 위쪽에 둔다(목표를 정문 쪽으로)
  const tgt = f.center.clone().sub(dir.clone().multiplyScalar(bare ? along * 0.2 : 0));
  const pos = tgt.clone().sub(dir.clone().multiplyScalar(d * 0.34)).add(new THREE.Vector3(0, d * 0.94, 0));
  return { pos, tgt };
}

/** 러버밴드(애플식): 한계 밖으로 나가면 넘친 만큼 저항이 커지고, 손을 떼면 스프링으로 한계 안으로 돌아온다.
 *  - 줌 한계(최대 축소) = 처음 화면 거리 × 1.15 → 바탕(지도 바깥) 가장자리가 보이기 전에 멈춘다
 *  - 이동 한계 = 지도 범위(가운데 기준 ±반폭) → 지도 밖 빈 곳으로 끌려가지 않는다
 *  - 모션 줄이기 설정이면 되돌아옴 애니메이션 없이 즉시 고정 */
export const RUBBER = { zoomOut: 1.15, give: 0.35, k: 2.2, settleMs: 140, springTime: 0.32 };
/** 넘친 비율 x(0~) → 실제로 더 움직이는 비율(0~give): 1 - 1/(1 + x·k) 꼴의 감쇠 */
export const rubberGain = (x: number) => 1 / (1 + Math.max(0, x) * RUBBER.k);

function Rig({ campus, api, bare }: { campus: CampusFile; api: React.MutableRefObject<CameraControls | null>; bare: boolean }) {
  const { size } = useThree();
  const ref = useRef<CameraControls>(null);
  const lim = useRef<{ maxD: number; half: THREE.Vector3; center: THREE.Vector3 } | null>(null);
  const last = useRef(0); // 마지막 입력 시각(ms)
  const springing = useRef(false);
  const base = useRef({ dolly: 1, truck: 1 });
  useEffect(() => {
    api.current = ref.current;
    const c = ref.current;
    if (!c) return;
    const v = homeView(campus, size.width / Math.max(1, size.height), bare);
    c.setLookAt(v.pos.x, v.pos.y, v.pos.z, v.tgt.x, v.tgt.y, v.tgt.z, false);
    (c as CameraControls & { _home?: typeof v })._home = v;
    const f = campusFrame(campus);
    lim.current = { maxD: v.pos.distanceTo(v.tgt) * RUBBER.zoomOut, half: f.size.clone().multiplyScalar(0.5), center: f.center.clone() };
    // 하드 한계는 러버밴드가 늘어날 수 있는 끝(한계 × (1+give)) — 그 안에서는 저항만 준다
    c.maxDistance = lim.current.maxD * (1 + RUBBER.give);
    base.current = { dolly: c.dollySpeed, truck: c.truckSpeed };
    const mark = () => { last.current = performance.now(); springing.current = false; };
    c.addEventListener('control', mark);
    c.addEventListener('controlstart', mark);
    return () => { c.removeEventListener('control', mark); c.removeEventListener('controlstart', mark); };
  }, [campus, size.width, size.height, api, bare]);
  useFrame(() => {
    const c = ref.current, L = lim.current;
    if (!c || !L) return;
    // 1) 저항: 한계를 넘은 만큼 줌·이동 속도를 줄인다(넘을수록 끈적하게)
    const overZ = Math.max(0, c.distance / L.maxD - 1);
    const tgt = c.getTarget(new THREE.Vector3());
    const dx = Math.max(0, Math.abs(tgt.x - L.center.x) - L.half.x) / Math.max(1, L.half.x);
    const dz = Math.max(0, Math.abs(tgt.z - L.center.z) - L.half.z) / Math.max(1, L.half.z);
    c.dollySpeed = base.current.dolly * (overZ > 0 ? rubberGain(overZ / RUBBER.give) : 1);
    c.truckSpeed = base.current.truck * rubberGain(Math.max(dx, dz) / RUBBER.give);
    // 2) 손을 뗀 뒤(settleMs 동안 입력 없음): 스프링으로 한계 안으로 되돌림
    if (springing.current || performance.now() - last.current < RUBBER.settleMs) return;
    if (overZ <= 1e-3 && dx <= 1e-3 && dz <= 1e-3) return;
    springing.current = true;
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const prev = c.smoothTime;
    c.smoothTime = RUBBER.springTime;
    const cx = Math.min(L.center.x + L.half.x, Math.max(L.center.x - L.half.x, tgt.x));
    const cz = Math.min(L.center.z + L.half.z, Math.max(L.center.z - L.half.z, tgt.z));
    if (dx > 1e-3 || dz > 1e-3) void c.moveTo(cx, tgt.y, cz, !reduce);
    if (overZ > 1e-3) void c.dollyTo(L.maxD, !reduce);
    window.setTimeout(() => { if (ref.current) ref.current.smoothTime = prev; }, RUBBER.springTime * 2500);
  });
  return <CameraControls ref={ref} makeDefault smoothTime={0.6} minPolarAngle={0.05} maxPolarAngle={Math.PI / 2.3} minDistance={4} maxDistance={400} />;
}

export default function CampusMapPane({ rows, dataCodes, selected, onPick, bare = false, onStep, onDetail, focus, roomFocus, onFocusMiss }: {
  rows: MapRow[]; dataCodes: Set<string>; selected: string | null;
  /** 건물 클릭(사용량 데이터가 없는 건물·번호 없는 건물도). code = 지도 번호, 없으면 '' */
  onPick: (name: string, code: string) => void;
  /** true = 머리글·범례 없이 지도와 조작 버튼만(화면 전체 배경으로 쓸 때, /v2) */
  bare?: boolean;
  /** 주면 방 데이터가 있는 건물(IT관)을 골랐을 때 "3D 자세히 보기" 버튼이 생긴다. 열고 닫을 때 알림 */
  onDetail?: (on: boolean) => void;
  /** 바깥(알림 목록 등)에서 고른 건물로 지도를 옮긴다. seq가 바뀔 때마다 한 번 */
  focus?: { code: string; seq: number } | null;
  /** AI 답의 focus(IT관 호실·층): 층·방 3D를 열고 그 방(없으면 그 층)으로 카메라를 옮긴다 */
  roomFocus?: { room?: string; floor?: number; seq: number } | null;
  /** 조작 막대의 ‹ › (이전·다음 건물 번호). 없으면 버튼을 안 그린다 */
  onStep?: (k: number) => void;
  /** focus 건물이 지도 파일에 없어 주변 번호 건물 쪽으로 옮겼을 때(이웃 번호들) */
  onFocusMiss?: (code: string, near: string[]) => void;
}) {
  const pal = useScene();
  const TM = useProfile().terms;
  const [campus, setCampus] = useState<CampusFile | null>(null);
  const [failed, setFailed] = useState(false);
  const [full, setFull] = useState(false); // 브라우저 전체 화면 또는(막힌 환경) 창을 화면 가득
  const wrap = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const visible = useRef(1);
  const visibleTo = useRef(1);
  const ctl = useRef<CameraControls | null>(null);

  // IT관(102) 자리에는 실제 IT관 3D 모델(창마다 그 시각 사용량 색). 데이터 = /twin 대표 주(배포 설정)의 월요일 14시
  const [itg, setItg] = useState<{ floors: Floor[]; usage: Usage; norm: number } | null>(null);
  useEffect(() => {
    if (currentDataset() !== DEFAULT_DATASET) return; // IT관 실물 모델은 부산대 현장 전용
    (async () => {
      const f = await loadFloors();
      const u = await loadRoomUsage(f.floors).catch(() => mockUsage(f.floors));
      setItg({ floors: f.floors, usage: u, norm: maxRoomKw(u) });
    })().catch(() => setItg(null));
  }, []);
  const itgFade = useRef(1);
  const itgFadeTo = useRef(1);
  // 3D 자세히 보기(IT관): 다른 건물은 사라지고 층·방이 나타난다
  const [detail, setDetail] = useState(false);
  const { data: detailData, goTo: detailGoTo, busy: detailBusy } = useDetailData(detail, itg?.floors ?? null);
  const detailNorm = useMemo(() => (detailData ? maxRoomKw(detailData.usage) : itg?.norm ?? 1), [detailData, itg]);
  const [hour, setHour] = useState(14);
  const [exploded, setExploded] = useState(false);
  const [dFloor, setDFloor] = useState<number | null>(null);
  const [dRoom, setDRoom] = useState<string | null>(null);
  // 자세히 보기 화면: 외관(창 색 = 방 사용량, 구 3D 첫 화면) ↔ 층별 내부. 층·방을 고르면 내부로
  const [dView, setDView] = useState<'exterior' | 'interior'>('exterior');
  const [rear, setRear] = useState(false); // 보기 설정: 외관 뒤(필로티)에서
  useEffect(() => { if (dFloor !== null || dRoom) setDView('interior'); }, [dFloor, dRoom]);
  useEffect(() => { if (detail) itgFadeTo.current = dView === 'exterior' ? 1 : 0; }, [detail, dView]);
  useEffect(() => { if (detailData) setHour(detailData.hour0); }, [detailData]);
  // 건물 높이 = 부산대 데이터의 지상 층수(public/itgwan/campus-floors.json). 지도 파일(OSM)에는 층수가 거의 없다
  const [floors, setFloors] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    if (currentDataset() !== DEFAULT_DATASET) { setFloors({}); return; } // 층수 파일은 부산대 전용
    fetch(`${BASE_PATH}/itgwan/campus-floors.json`).then((r) => (r.ok ? r.json() : null))
      .then((j) => setFloors(j?.floors ?? {})).catch(() => setFloors({}));
  }, []);
  const floorsOf = useCallback((b: CampusBuilding) => (b.code && floors ? floors[b.code] ?? null : null), [floors]);
  useEffect(() => {
    // 데이터셋별 지도: pnu = /itgwan/campus.json, 다른 현장 = /sites/<id>/campus.json (없으면 '동 목록' 격자로)
    fetch(siteAsset('campus.json')).then((r) => { if (!r.ok) throw new Error('campus'); return r.json(); })
      .then(setCampus).catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener('fullscreenchange', on);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.fullscreenElement) setFull(false); };
    addEventListener('keydown', esc);
    return () => { document.removeEventListener('fullscreenchange', on); removeEventListener('keydown', esc); };
  }, []);

  // 브리핑 campus_map 행: 건물 번호 → 예상 대비 %, 이름
  const byCode = useMemo(() => new Map(rows.filter((r) => r.building_code != null).map((r) => [String(r.building_code), r])), [rows]);
  const status: CampusStatus = useMemo(() => ({
    data: dataCodes,
    alerts: new Map([...byCode].filter(([, r]) => r.level === 'warn' || r.level === 'alert')
      .map(([c, r]) => [c, typeof r.rel === 'number' ? `주의 · ${TM.site}보다 ${r.rel > 0 ? '+' : ''}${r.rel.toFixed(1)}%p` : `주의 · 예상 대비 ${typeof r.value === 'number' ? `${r.value > 0 ? '+' : ''}${r.value.toFixed(1)}%` : '증가'}`])),
  }), [byCode, dataCodes]);
  const colorOf = useCallback((b: CampusBuilding) => {
    if (!b.code) return null;
    const r = byCode.get(b.code);
    if (r && typeof r.rel === 'number') return pctColor(r.rel);
    if (r && typeof r.value === 'number') return pctColor(r.value);
    return null; // 사용량 데이터 없는 건물 = 기본 회색
  }, [byCode]);
  // 선택 건물의 번호 배지 강조(.sel). 배지는 Campus가 다시 만들 수 있어 추가될 때마다 다시 칠한다
  const selCode = useMemo(() => (selected ? String(rows.find((r) => String(r.name) === selected)?.building_code ?? '') : ''), [selected, rows]);
  useEffect(() => {
    const root = overlay.current;
    if (!root) return;
    const apply = () => root.querySelectorAll('.cmp-badge').forEach((e) => e.classList.toggle('sel', !!selCode && e.textContent === selCode));
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(root, { childList: true });
    return () => mo.disconnect();
  }, [selCode, campus]);
  // 건물 클릭: 지도가 그 건물로 확대되며 다가간다(IT관은 더 가까이)
  const centerOf = (b: CampusBuilding) => [b.poly.reduce((a, p) => a + p[0], 0) / b.poly.length, b.poly.reduce((a, p) => a + p[1], 0) / b.poly.length];
  const flyTo = (b: CampusBuilding) => {
    const c = ctl.current;
    if (!c || !b.poly.length) return;
    const [cx, cy] = centerOf(b);
    visibleTo.current = 1; // IT관도 다른 건물과 같은 거리(층·방은 자세히 보기에서)
    const t = campusToWorld(cx, cy, 0);
    const h = ((b.code && floors?.[b.code]) || b.levels || 4) * 0.62; // 건물 높이(층 × 층 높이)
    void c.setLookAt(t.x + 14, h + 18, t.z + 20, t.x, h / 2, t.z, true);
  };
  // 모든 건물이 카드를 연다(데이터 없는 건물은 카드에 '사용량 데이터 없음'). 이름은 백엔드 이름 우선(질문에 그대로 쓰므로)
  const pick = (b: CampusBuilding) => {
    const code = b.code ?? '';
    onPick(String((code && byCode.get(code)?.name) || b.name || (code ? `${code}동` : '이름 없는 건물')), code);
    // 방 데이터가 있는 건물(IT관)은 누르면 바로 층·방 3D로(카메라는 Interior가 건물 전체 구도로 옮긴다)
    if (onDetail && itg && DETAIL_CODES.has(code)) { if (!detail) openDetail(); return; }
    flyTo(b);
  };

  const openDetail = () => {
    setDetail(true); setDFloor(null); setDRoom(null); setExploded(false); setDView('exterior'); setRear(false);
    visibleTo.current = 0; itgFadeTo.current = 0; // 카메라는 Interior가 건물 전체 구도로 옮긴다
    onDetail?.(true);
  };
  // back = IT관을 다른 건물처럼 한 걸음 떨어진 구도로(처음 위치 버튼이면 false: reset이 카메라를 옮긴다)
  const exitDetail = (back = true) => {
    setDetail(false); setDRoom(null); setDFloor(null);
    itgFadeTo.current = 1; visibleTo.current = 1;
    onDetail?.(false);
    const me = campus?.buildings.find((x) => x.code === '102');
    if (back && me) flyTo(me);
  };
  // 버튼 축소·확대: 정해진 비율만큼 dollyTo — 한계 밖이면 Rig의 러버밴드가 되돌린다
  const dolly = (k: number) => { const c = ctl.current; if (c) { c.dispatchEvent({ type: 'control' }); void c.dollyTo(c.distance * k, true); } };
  const rotate = (deg: number) => { void ctl.current?.rotate((deg * Math.PI) / 180, 0, true); };
  // 바깥에서 고른 건물로 이동(지도에서 누른 것처럼 확대). 자세히 보기 중이면 먼저 닫는다
  // 지도 파일(OSM)에는 번호 없는 건물이 많다(예: 703 미술관). 그때는 같은 번호대에서 가장 가까운 번호 건물(702·704) 사이로 조금 멀리서 옮긴다
  useEffect(() => {
    if (!focus || !campus) return;
    const c = ctl.current;
    if (detail) exitDetail(false);
    const b = campus.buildings.find((x) => x.code === focus.code);
    if (b) { flyTo(b); return; }
    const base = parseInt(focus.code, 10);
    if (!c || Number.isNaN(base)) return;
    const near = campus.buildings.filter((x) => x.code && x.poly.length && Math.floor(parseInt(x.code, 10) / 100) === Math.floor(base / 100))
      .map((x) => ({ x, d: Math.abs(parseInt(x.code!, 10) - base) })).sort((p, q) => p.d - q.d).slice(0, 2).map((v) => v.x);
    if (!near.length) return;
    const cs = near.map(centerOf);
    const t = campusToWorld(cs.reduce((a, p) => a + p[0], 0) / cs.length, cs.reduce((a, p) => a + p[1], 0) / cs.length, 0);
    visibleTo.current = 1;
    void c.setLookAt(t.x + 22, 32, t.z + 32, t.x, 0, t.z, true);
    onFocusMiss?.(focus.code, near.map((x) => x.code!));
  }, [focus?.seq, campus]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!roomFocus || !itg) return;
    const f = roomFocus.room ? itg.floors.find((fl) => fl.rooms.some((r) => r.id === roomFocus.room)) : undefined;
    const level = f?.level ?? roomFocus.floor ?? null;
    if (level === null && !f) return;
    if (!detail) openDetail();
    setDFloor(level); setDRoom(f ? roomFocus.room! : null);
  }, [roomFocus?.seq, itg]); // eslint-disable-line react-hooks/exhaustive-deps
  const reset = () => {
    const c = ctl.current as (CameraControls & { _home?: { pos: THREE.Vector3; tgt: THREE.Vector3 } }) | null;
    const v = c?._home;
    if (detail) exitDetail(false);
    visibleTo.current = 1;
    if (c && v) void c.setLookAt(v.pos.x, v.pos.y, v.pos.z, v.tgt.x, v.tgt.y, v.tgt.z, true);
  };
  const toggleFull = () => {
    if (document.fullscreenElement) { void document.exitFullscreen(); return; }
    if (full) { setFull(false); return; }
    const el = wrap.current;
    // 전체 화면이 막힌 환경(임베드 등)에서는 창을 화면 가득 키운다(Esc로 닫기)
    if (el?.requestFullscreen) el.requestFullscreen().catch(() => setFull(true));
    else setFull(true);
  };

  return (
    <section className={`campus-pane${full ? ' full' : ''}${bare ? ' bare' : ''}`} ref={wrap} aria-label={`${TM.site} 3D 지도`}>
      {!bare && <div className="campus-pane-head">
        <b>{TM.site} {campus || !failed ? '지도' : `${TM.unit} 목록`}</b>
        <span>{TM.unit} 색 = 예상 대비 사용량 · 클릭하면 {TM.unit} 카드{selected ? ` · 선택: ${selected}` : ''}</span>
      </div>}
      {campus ? (
        <Canvas className="campus-canvas" camera={{ fov: 40, near: 0.5, far: 4000, position: [0, 200, 80] }} dpr={[1, 2]}>
          <color attach="background" args={[pal.stage]} />
          <ambientLight intensity={pal.ambient} />
          <directionalLight position={[6, 14, 8]} intensity={pal.dir} />
          {/* IT관(102)도 평소엔 다른 건물처럼 윤곽 상자 + 예상 대비 사용량 색. 누르면 층·방 3D(자세히 보기)로 들어간다 */}
          <Campus campus={campus} status={status} visible={visible} overlay={overlay} onPick={pick} mode={pal.mode} withSelf colorOf={colorOf} floorsOf={floorsOf} />
          {detail && itg && (
            <Suspense fallback={null}>
              <Interior floors={itg.floors} usage={detailData?.usage ?? itg.usage} hour={detailData ? hour : 14} norm={detailNorm}
                exploded={exploded} shadows={false} bloom={false} selectedFloor={dFloor} selectedRoom={dRoom}
                alertRooms={detailData?.anomaly ? new Set([detailData.anomaly.room_id]) : NO_SET}
                activeAlerts={detailData && alertAt(detailData.anomaly, detailData.usage, hour) ? new Set([detailData.anomaly!.room_id]) : NO_SET}
                labels={[...(detailData?.anomaly ? [{ room: detailData.anomaly.room_id, text: `${detailData.anomaly.room_id} ${detailData.anomaly.name}` }] : []),
                  ...(dRoom && dRoom !== detailData?.anomaly?.room_id ? [{ room: dRoom, text: dRoom }] : [])]}
                focus={{ kind: 'building' }} mode="interior" pal={pal} fade={itgFade} shell rear={rear && dView === 'exterior'}
                onPickRoom={(id) => { setDRoom(id); const f = itg.floors.find((fl) => fl.rooms.some((r) => r.id === id)); if (f) setDFloor(f.level); }} />
            </Suspense>
          )}
          <Fader pairs={[[visible, visibleTo], [itgFade, itgFadeTo]]} />
          <Rig campus={campus} api={ctl} bare={bare} />
        </Canvas>
      ) : failed && rows.length ? (
        // 지도 파일이 없는 현장: 동(건물) 목록을 HUD 격자로 — 색 = 예상 대비 %, 누르면 분석
        <div className="campus-grid" role="list">
          {rows.map((r) => {
            const code = String(r.building_code ?? '');
            const pct = typeof r.value === 'number' ? (r.value as number) : null;
            return (
              <button key={code || String(r.name)} role="listitem" className={`campus-tile${selected === r.name ? ' on' : ''}`}
                style={{ borderColor: pct == null ? undefined : pctColor(pct) }} onClick={() => onPick(String(r.name), code)}>
                <i style={{ background: pct == null ? undefined : pctColor(pct) }} />
                <b>{String(r.name)}</b>
                <small className="num">{pct == null ? '데이터 없음' : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`}</small>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="campus-pane-msg" role="status">{failed ? `${TM.site} 지도를 불러오지 못했습니다.` : `${TM.site} 지도를 불러오는 중…`}</div>
      )}
      <div className="cmp-overlay" ref={overlay}><div className="cmp-tip" /></div>
      {onDetail && !detail && itg && DETAIL_CODES.has(selCode) && (
        <button className="cmp-detail-open" onClick={openDetail}>IT관 3D 자세히 보기<small>층·방별 사용량</small></button>
      )}
      {detail && itg && (
        <DetailHud floors={itg.floors} data={detailData} goTo={detailGoTo} busy={detailBusy} norm={detailNorm} mode={pal.mode}
          view={dView} setView={setDView} rear={rear} setRear={setRear} hour={hour} setHour={setHour} exploded={exploded} setExploded={setExploded}
          floor={dFloor} setFloor={setDFloor} room={dRoom} setRoom={setDRoom} onExit={() => exitDetail()} />
      )}
      {!bare && <div className="campus-legend" aria-label="색 기준: 예상 대비 사용량">
        <span>{PCT_RANGE[0]}%</span><i style={{ background: HEAT_GRADIENT }} /><span>+{PCT_RANGE[1]}%</span>
        <em>회색 = 데이터 없음</em>
      </div>}
      <div className="campus-tools" role="toolbar" aria-label="지도 조작">
        {onStep && <button onClick={() => onStep(-1)} title="이전 번호 건물" aria-label="이전 번호 건물">‹</button>}
        {onStep && <button onClick={() => onStep(1)} title="다음 번호 건물" aria-label="다음 번호 건물">›</button>}
        <button onClick={() => dolly(0.75)} title="확대" aria-label="확대">＋</button>
        <button onClick={() => dolly(1.33)} title="축소" aria-label="축소">－</button>
        <button onClick={() => rotate(-30)} title="왼쪽으로 돌리기" aria-label="왼쪽으로 돌리기">⟲</button>
        <button onClick={() => rotate(30)} title="오른쪽으로 돌리기" aria-label="오른쪽으로 돌리기">⟳</button>
        <button onClick={reset} title="처음 위치" aria-label="처음 위치">⌂</button>
        <button onClick={toggleFull} title={full ? '전체 화면 닫기' : '전체 화면'} aria-label={full ? '전체 화면 닫기' : '전체 화면'}>{full ? '⤡' : '⛶'}</button>
      </div>
    </section>
  );
}
