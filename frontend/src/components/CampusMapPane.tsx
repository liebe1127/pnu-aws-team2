'use client';
// 첫 화면 왼쪽 창: 부산대 캠퍼스 3D 지도(IT관 포함). 건물 = 예상 대비 사용량 색(초록→노랑→빨강), 클릭 = 오른쪽에 그 건물 분석.
// 조작: 드래그 회전 · 휠 확대/축소 · 오른쪽 드래그 이동 + 버튼(전체 화면, 확대, 축소, 왼쪽/오른쪽 회전, 처음 위치).
import { Canvas, useThree } from '@react-three/fiber';
import { CameraControls } from '@react-three/drei';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import Campus, { campusFrame, campusToWorld, type CampusBuilding, type CampusFile, type CampusStatus } from '@/itgwan/Campus';
import { useScene } from '@/itgwan/sceneTheme';
import { HEAT_GRADIENT, PCT_RANGE, pctColor } from '@/lib/campus-status';
import { siteAsset } from '@/lib/dataset';
import { useProfile } from '@/lib/terms';


export interface MapRow { building_code?: unknown; name?: unknown; value?: unknown; level?: unknown }

/** 처음 구도: 캠퍼스 전체가 창에 들어오게 위에서 비스듬히 */
function homeView(campus: CampusFile, aspect: number) {
  const f = campusFrame(campus);
  const d = Math.max(f.size.z / 0.72, f.size.x / (0.72 * Math.max(0.6, aspect))) * 0.9;
  const tgt = f.center.clone();
  return { pos: tgt.clone().add(new THREE.Vector3(0, d * 0.94, d * 0.34)), tgt };
}

function Rig({ campus, api }: { campus: CampusFile; api: React.MutableRefObject<CameraControls | null> }) {
  const { size } = useThree();
  const ref = useRef<CameraControls>(null);
  useEffect(() => {
    api.current = ref.current;
    const c = ref.current;
    if (!c) return;
    const v = homeView(campus, size.width / Math.max(1, size.height));
    c.setLookAt(v.pos.x, v.pos.y, v.pos.z, v.tgt.x, v.tgt.y, v.tgt.z, false);
    (c as CameraControls & { _home?: typeof v })._home = v;
  }, [campus, size.width, size.height, api]);
  return <CameraControls ref={ref} makeDefault smoothTime={0.6} minPolarAngle={0.05} maxPolarAngle={Math.PI / 2.3} minDistance={4} maxDistance={400} />;
}

export default function CampusMapPane({ rows, dataCodes, selected, onPick }: {
  rows: MapRow[]; dataCodes: Set<string>; selected: string | null; onPick: (name: string, code: string) => void;
}) {
  const pal = useScene();
  const TM = useProfile().terms;
  const [campus, setCampus] = useState<CampusFile | null>(null);
  const [failed, setFailed] = useState(false);
  const [full, setFull] = useState(false); // 브라우저 전체 화면 또는(막힌 환경) 창을 화면 가득
  const wrap = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const visible = useRef(1);
  const ctl = useRef<CameraControls | null>(null);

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
      .map(([c, r]) => [c, `주의 · 예상 대비 ${typeof r.value === 'number' ? `${r.value > 0 ? '+' : ''}${r.value.toFixed(1)}%` : '증가'}`])),
  }), [byCode, dataCodes]);
  const colorOf = useCallback((b: CampusBuilding) => {
    if (!b.code) return null;
    const r = byCode.get(b.code);
    if (r && typeof r.value === 'number') return pctColor(r.value);
    return null; // 사용량 데이터 없는 건물 = 기본 회색
  }, [byCode]);
  // 건물 클릭: 지도가 그 건물로 확대되며 다가가고(IT관은 더 가까이), 오른쪽에 그 건물 분석
  const flyTo = (b: CampusBuilding) => {
    const c = ctl.current;
    if (!c || !b.poly.length) return;
    const cx = b.poly.reduce((a, p) => a + p[0], 0) / b.poly.length;
    const cy = b.poly.reduce((a, p) => a + p[1], 0) / b.poly.length;
    const t = campusToWorld(cx, cy, 0);
    const near = b.code === '102' ? 1.3 : 1.6;
    void c.setLookAt(t.x + 10 * near, 16 * near, t.z + 14 * near, t.x, 0, t.z, true);
  };
  const pick = (b: CampusBuilding) => {
    flyTo(b);
    if (!b.code || !(dataCodes.has(b.code) || byCode.has(b.code))) return;
    onPick(String(byCode.get(b.code)?.name ?? b.name), b.code);
  };

  const dolly = (k: number) => { const c = ctl.current; if (c) void c.dolly(c.distance * k, true); };
  const rotate = (deg: number) => { void ctl.current?.rotate((deg * Math.PI) / 180, 0, true); };
  const reset = () => {
    const c = ctl.current as (CameraControls & { _home?: { pos: THREE.Vector3; tgt: THREE.Vector3 } }) | null;
    const v = c?._home;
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
    <section className={`campus-pane${full ? ' full' : ''}`} ref={wrap} aria-label={`${TM.site} 3D 지도`}>
      <div className="campus-pane-head">
        <b>{TM.site} {campus || !failed ? '지도' : `${TM.unit} 목록`}</b>
        <span>{TM.unit} 색 = 예상 대비 사용량 · 클릭하면 오른쪽에 분석{selected ? ` · 선택: ${selected}` : ''}</span>
      </div>
      {campus ? (
        <Canvas className="campus-canvas" camera={{ fov: 40, near: 0.5, far: 4000, position: [0, 200, 80] }} dpr={[1, 2]}>
          <color attach="background" args={[pal.stage]} />
          <Campus campus={campus} status={status} visible={visible} overlay={overlay} onPick={pick} mode={pal.mode} withSelf colorOf={colorOf} />
          <Rig campus={campus} api={ctl} />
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
      <div className="campus-legend" aria-label="색 기준: 예상 대비 사용량">
        <span>{PCT_RANGE[0]}%</span><i style={{ background: HEAT_GRADIENT }} /><span>+{PCT_RANGE[1]}%</span>
        <em>회색 = 데이터 없음</em>
      </div>
      <div className="campus-tools" role="toolbar" aria-label="지도 조작">
        <button onClick={toggleFull} title={full ? '전체 화면 닫기' : '전체 화면'} aria-label={full ? '전체 화면 닫기' : '전체 화면'}>{full ? '⤡' : '⛶'}</button>
        <button onClick={() => dolly(0.75)} title="확대" aria-label="확대">＋</button>
        <button onClick={() => dolly(1.33)} title="축소" aria-label="축소">－</button>
        <button onClick={() => rotate(-30)} title="왼쪽으로 돌리기" aria-label="왼쪽으로 돌리기">⟲</button>
        <button onClick={() => rotate(30)} title="오른쪽으로 돌리기" aria-label="오른쪽으로 돌리기">⟳</button>
        <button onClick={reset} title="처음 위치" aria-label="처음 위치">⌂</button>
      </div>
    </section>
  );
}
