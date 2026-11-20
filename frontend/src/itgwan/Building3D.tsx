'use client';
// IT관 3D: 층 슬랩 + 방 블록(사용량 히트맵) + 유리 외피 + 이상 방 맥동 발광 + 층 분해
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { CameraControls, Edges, Html } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { Floor, Room, Usage } from './data';
import { NON_METERED, levelBase } from './data';
import { C, SCENE, WORLD, heatColor, hudShell, type Mode, type ScenePalette } from './tokens';
import { useScene } from './sceneTheme';
import Campus, { campusFrame, type CampusBuilding, type CampusFile, type CampusStatus } from './Campus';
import Exterior, { GenericExterior } from './Exterior';
import { DEFAULT_DATASET, currentDataset } from '@/lib/dataset';
import { skyAt } from './sky';

const S = WORLD.scale;
const CX = 50 * S;
const CZ = 20 * S;

export interface SceneProps {
  floors: Floor[];
  usage: Usage;
  hour: number; // 0~167
  norm: number; // 색 정규화 기준 kW
  exploded: boolean;
  shadows: boolean;
  bloom: boolean;
  selectedFloor: number | null;
  selectedRoom: string | null;
  alertRooms: Set<string>; // 이상으로 판정된 방(위치 표시)
  activeAlerts: Set<string>; // 지금 시각에 실제로 이상이 진행 중인 방(맥동·빨간 창)
  labels: { room: string; text: string }[];
  /** 닫기 직전 true: drei Html 라벨을 Canvas보다 먼저 내린다(같이 내리면 React가 removeChild 오류를 낸다) */
  hideLabels?: boolean;
  focus: { kind: 'building' } | { kind: 'floor'; level: number } | { kind: 'room'; id: string } | { kind: 'ext'; view: 'front' | 'rear' | 'corner' | 'zoom'; room?: string };
  mode: 'exterior' | 'interior';
  onPickRoom: (id: string) => void;
  onClearSelection?: () => void;
  // 첫 화면 스크롤 서사: 진행도 0(캠퍼스) → 1(IT관 자유 조작). 없으면 바로 IT관
  scroll?: React.MutableRefObject<number>;
  campus?: CampusFile | null;
  campusStatus?: CampusStatus;
  overlay?: React.RefObject<HTMLDivElement | null>;
  onCampusPick?: (b: CampusBuilding) => void;
  onAzimuth?: (deg: number) => void; // 방위계(카메라 방위, 북=0)
  pal?: ScenePalette & { mode: Mode }; // 다크/라이트 장면 색(Building3D가 채운다)
}

const sstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/** 스크롤 진행도 → 캠퍼스 불투명도(0.42~0.68 사이에 사라짐) */
export const campusOpacity = (p: number) => 1 - 0.5 * sstep(0.2, 0.36, p) - 0.5 * sstep(0.45, 0.66, p); // 하강하며 반투명 → 사라짐
export const FREE_AT = 0.985;
/** 호실 클릭은 IT관까지 다 내려온 뒤에만(캠퍼스 단계 클릭은 캠퍼스 지도가 받는다) */
const canPickRooms = (p: { scroll?: React.MutableRefObject<number> }) => !p.scroll || p.scroll.current >= FREE_AT;

function shapeOf(poly: number[][]) {
  const s = new THREE.Shape();
  poly.forEach(([x, y], i) => (i ? s.lineTo(x * S - CX, y * S - CZ) : s.moveTo(x * S - CX, y * S - CZ)));
  s.closePath();
  return s;
}

/** 층 index → 높이. B1(level 0)은 지면 아래. */
function floorY(level: number, exploded: number) {
  const idx = level === 0 && levelBase() === 1 ? -1 : level - levelBase();
  return idx * WORLD.floorH * exploded;
}

function useExplode(target: boolean) {
  const v = useRef(1);
  useFrame((_, dt) => {
    const goal = target ? WORLD.explode : 1;
    v.current += (goal - v.current) * Math.min(1, dt * 4);
  });
  return v;
}

function FloorGroup({ floor, props, explode, fade }: { floor: Floor; props: SceneProps; explode: React.MutableRefObject<number>; fade: React.MutableRefObject<number> }) {
  const g = useRef<THREE.Group>(null);
  const dim = props.selectedFloor !== null && props.selectedFloor !== floor.level;
  useFrame(() => {
    if (!g.current) return;
    g.current.position.y = floorY(floor.level, explode.current);
    g.current.visible = fade.current < 0.97; // 외관이 거의 사라지면 내부(히트맵) 등장
  });

  const slabGeo = useMemo(() => {
    const geos = [floor.outline, floor.outline2].filter(Boolean).map((p) => {
      const geo = new THREE.ExtrudeGeometry(shapeOf(p as number[][]), { depth: WORLD.slab, bevelEnabled: false });
      geo.rotateX(Math.PI / 2);
      return geo;
    });
    return geos;
  }, [floor]);
  const shellGeo = useMemo(() => {
    return [floor.outline, floor.outline2].filter(Boolean).map((p) => {
      const geo = new THREE.ExtrudeGeometry(shapeOf(p as number[][]), { depth: WORLD.floorH * 0.9, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      return geo;
    });
  }, [floor]);
  const edges = useMemo(() => shellGeo.map((g2) => new THREE.EdgesGeometry(g2, 30)), [shellGeo]);
  const pal = props.pal ?? { ...SCENE.dark, mode: 'dark' as Mode };
  const hud = useMemo(() => ({
    slab: hudShell(THREE, 0.35, pal.mode), slabDim: hudShell(THREE, 0.08, pal.mode), shell: hudShell(THREE, 0.15, pal.mode), shellDim: hudShell(THREE, 0.04, pal.mode),
  }), [pal.mode]);

  return (
    <group ref={g}>
      {slabGeo.map((geo, i) => (
        <mesh key={`s${i}`} geometry={geo} material={dim ? hud.slabDim : hud.slab} />
      ))}
      {floor.rooms.map((r) => (
        <RoomBlock key={r.id} room={r} props={props} dim={dim} />
      ))}
      {shellGeo.map((geo, i) => (
        <group key={`g${i}`}>
          <mesh geometry={geo} material={dim ? hud.shellDim : hud.shell} />
          <lineSegments geometry={edges[i]}>
            <lineBasicMaterial color={pal.edge} transparent opacity={dim ? 0.08 : pal.edgeOpacity} depthWrite={false} />
          </lineSegments>
        </group>
      ))}
    </group>
  );
}

function RoomBlock({ room, props, dim }: { room: Room; props: SceneProps; dim: boolean }) {
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const mesh = useRef<THREE.Mesh>(null);
  const metered = !NON_METERED.includes(room.type);
  const isCore = room.type === 'EV' || room.type === '계단' || room.type === '화장실';
  const alert = props.activeAlerts.has(room.id);
  const sel = props.selectedRoom === room.id;
  const kw = props.usage.rooms[room.id]?.[props.hour] ?? 0;
  const t = metered ? Math.min(1, kw / props.norm) : 0;
  const pal = props.pal ?? { ...SCENE.dark, mode: 'dark' as Mode };
  const color = room.type === '외부' ? pal.garden : room.type === '복도' ? pal.slab : isCore ? pal.core : heatColor(t, pal.mode);
  const base = useMemo(() => new THREE.Color(color), [color]);
  const h = room.type === '복도' || room.type === '외부' ? 0.012 : isCore ? 0.03 : 0.05 + 0.32 * t;
  const target = useRef(h);
  target.current = h;

  useFrame(({ clock }, dt) => {
    if (mesh.current) {
      const cur = mesh.current.scale.y;
      mesh.current.scale.y = cur + (target.current - cur) * Math.min(1, dt * 6);
      mesh.current.position.y = WORLD.slab / 2 + mesh.current.scale.y / 2;
    }
    if (mat.current) {
      // 사용량 색이 곧 자체 발광(조명은 거의 없음). 이상 = 마젠타 맥동(흰색으로 날리지 않게 약하게).
      // 선택은 발광이 아니라 흰 외곽선(Edges)으로만 표시 → 고른 방의 사용량 색이 그대로 보인다
      if (alert && !dim) {
        const p = REDUCED_MOTION ? 0.5 : 0.5 + 0.5 * Math.sin(clock.elapsedTime * 3.2);
        mat.current.color.set(C.alert);
        mat.current.emissive.set(C.alert).lerp(WHITE, sel ? 0 : 0.2 * p);
        mat.current.emissiveIntensity = sel ? 0.9 : 0.9 + 1.1 * p;
      } else {
        mat.current.color.copy(base);
        mat.current.emissive.copy(base);
        mat.current.emissiveIntensity = metered && !isCore ? 0.75 : 0.35;
      }
    }
  });

  const pad = 0.12; // 벽 두께 느낌의 여백(평면 단위)
  return (
    <mesh
      ref={mesh}
      position={[(room.x + room.w / 2) * S - CX, 0.1, (room.y + room.h / 2) * S - CZ]}
      scale={[Math.max(0.01, (room.w - pad) * S * 1.02), 0.05, Math.max(0.01, (room.h - pad) * S * 1.02)]}
      castShadow={props.shadows}
      // 캠퍼스 단계(하강 전)에는 호실을 고르지 않고 클릭을 캠퍼스 지도(IT관 → 하강)로 넘긴다
      onClick={(e) => { if (!metered || dim || !canPickRooms(props)) return; e.stopPropagation(); props.onPickRoom(room.id); }}
      onPointerOver={(e) => { if (metered && !dim && canPickRooms(props)) { e.stopPropagation(); document.body.style.cursor = 'pointer'; } }}
      onPointerOut={() => { document.body.style.cursor = ''; }}
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial ref={mat} color={color} transparent
        opacity={dim ? 0.1 : props.selectedRoom && !sel && !alert ? 0.18 : room.type === '복도' || room.type === '외부' ? 0.5 : 0.82}
        roughness={0.4} metalness={0.1} toneMapped={!alert} />
      {alert && !dim && !REDUCED_MOTION && <Sparks />}
      {sel && <Edges scale={1.04} lineWidth={2} color={pal.select} toneMapped={false} />}
    </mesh>
  );
}

const WHITE = new THREE.Color('#ffffff');
// 모션 줄이기 설정이면 이상 방 맥동·파티클을 끈다(색으로만 표시)
const REDUCED_MOTION = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** 이상 방 주변 미세 파티클(방 상자 좌표계 안, 적은 수) */
function Sparks() {
  const pts = useRef<THREE.Points>(null);
  const geo = useMemo(() => {
    const n = 36;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = Math.random() - 0.5; a[i * 3 + 1] = Math.random() * 1.5 - 0.5; a[i * 3 + 2] = Math.random() - 0.5; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(a, 3));
    return g;
  }, []);
  useFrame((_, dt) => {
    const p = pts.current;
    if (!p) return;
    const a = p.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < a.count; i++) { let y = a.getY(i) + dt * 0.35; if (y > 1.4) y = -0.5; a.setY(i, y); }
    a.needsUpdate = true;
  });
  return (
    <points ref={pts} geometry={geo}>
      <pointsMaterial color={C.alert} size={0.035} sizeAttenuation transparent opacity={0.85} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
    </points>
  );
}

function Labels({ props, explode }: { props: SceneProps; explode: React.MutableRefObject<number> }) {
  const idx = useMemo(() => {
    const m = new Map<string, { r: Room; level: number }>();
    props.floors.forEach((f) => f.rooms.forEach((r) => m.set(r.id, { r, level: f.level })));
    return m;
  }, [props.floors]);
  return (
    <>
      {/* drei Html: 목록의 첫 라벨이 그려지지 않는 현상이 있어(원인 미확정) 보이지 않는 빈 라벨을 맨 앞에 둔다 */}
      <Html position={[0, -50, 0]} style={{ visibility: 'hidden', pointerEvents: 'none' }}><span /></Html>
      {(props.hideLabels ? [] : props.labels).map(({ room, text }) => {
        const it = idx.get(room);
        if (!it) return null;
        return <FloatingLabel key={room} room={it.r} level={it.level} text={text} explode={explode} alert={props.activeAlerts.has(room)} dim={props.alertRooms.has(room) && !props.activeAlerts.has(room)} left={props.selectedRoom === room} />;
      })}
    </>
  );
}

// left: 고른 방은 오른쪽에 방 패널이 열리므로 라벨을 왼쪽으로 뻗게 한다(가려지지 않게)
function FloatingLabel({ room, level, text, explode, alert, dim, left }: { room: Room; level: number; text: string; explode: React.MutableRefObject<number>; alert: boolean; dim?: boolean; left?: boolean }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => { if (g.current) g.current.position.y = floorY(level, explode.current) + 0.5; });
  return (
    <group ref={g} position={[(room.x + room.w / 2) * S - CX, 0, (room.y + room.h / 2) * S - CZ]}>
      <Html distanceFactor={9} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
        <div className={`itg-tag hud-target ${alert ? 'alert' : ''} ${dim ? 'dim' : ''} ${left ? 'left' : ''}`}><i className="cross" /><i className="leader" /><span>{text}</span></div>
      </Html>
    </group>
  );
}

/** 다른 현장 외관 첫 구도: 도면 상자(가로·깊이·높이)가 화면에 꽉 차도록 북동쪽 위에서 비스듬히 */
function genericFrame(floors: Floor[]) {
  const pts = floors.flatMap((f) => f.outline);
  if (!pts.length) return { pos: new THREE.Vector3(8, 6, -10), tgt: new THREE.Vector3(0, 0.5, 0) };
  const xs = pts.map((p) => p[0] * S - CX), zs = pts.map((p) => p[1] * S - CZ);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const w = Math.max(...xs) - Math.min(...xs), d = Math.max(...zs) - Math.min(...zs);
  const span = Math.max(w, d * 1.6); // 가로 화면이라 깊이는 덜 차지한다
  const dist = span * 1.55 + 3; // fov 40 기준: 패널(좌·우)을 피해 6칸 전체가 가운데에 들어오게
  const h = genericHeight(floors);
  const tgt = new THREE.Vector3(cx, h * 0.5, cz);
  return { pos: tgt.clone().add(new THREE.Vector3(0.45, 0.62, -0.65).normalize().multiplyScalar(dist)), tgt };
}

/** 다른 현장 칸 상자의 높이: 도면 짧은 변의 약 20% (0.6~3 단위) — 납작한 판으로 보이지 않게 */
export function genericHeight(floors: Floor[]) {
  const pts = floors.flatMap((f) => f.outline);
  if (!pts.length) return 1;
  const w = (Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]))) * S;
  const d = (Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]))) * S;
  return Math.min(3, Math.max(0.6, Math.min(w, d) * 0.2));
}

function CameraRig({ props, explode }: { props: SceneProps; explode: React.MutableRefObject<number> }) {
  const cc = useRef<CameraControls>(null);
  const key = JSON.stringify(props.focus) + props.exploded;
  useEffect(() => {
    const c = cc.current;
    if (!c) return;
    const ex = props.exploded ? WORLD.explode : 1;
    const top = floorY(10, ex);
    // 북동쪽에서 본다(903 등 북쪽 줄과 동쪽 끝 강의실이 한 화면에). 왼쪽 패널에 가리지 않게 화면 오른쪽으로 비킨다.
    // 북동 시점의 화면 오른쪽 방향 = (-0.75, 0, -0.66) → 대상점을 반대(+x, +z)로 옮기면 건물이 오른쪽에 놓인다.
    const sh = (k: number) => [0.75 * k, 0.66 * k] as const;
    if (props.focus.kind === 'ext' && currentDataset() !== DEFAULT_DATASET) {
      const g = genericFrame(props.floors);
      c.setLookAt(g.pos.x, g.pos.y, g.pos.z, g.tgt.x, g.tgt.y, g.tgt.z, true);
      void explode;
      return;
    }
    if (props.focus.kind === 'ext') {
      // 외관 프리셋(사진 구도): 정면 = 북쪽에서 약간 올려다봄, 뒤 = 남동쪽 필로티, 모서리 = 북동 높게
      if (props.focus.view === 'front') {
        // 사진 2 구도: 동쪽 앞 모서리에서 낮게 올려다보는 3/4 시점(정면·동쪽 면이 함께 보여 입체감)
        c.setLookAt(10.5, 0.45, -13.2, 1.4, 3.5, -0.6, true);
      } else if (props.focus.view === 'zoom' && props.focus.room) {
        const id = props.focus.room;
        const f = props.floors.find((fl) => fl.rooms.some((r) => r.id === id));
        const r = f?.rooms.find((rr) => rr.id === id);
        if (f && r) {
          // 방이 닿은 외벽(가장 가까운 면) 쪽에서 비스듬히 본다 — 정면에 창이 없는 방(예: 310 서쪽 끝)도 창이 보이게
          const xs = f.outline.map((p) => p[0]);
          const ys = f.outline.map((p) => p[1]);
          const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
          const faces = [
            { d: r.y - y0, n: [0, -1], t: [1, 0], p: [r.x + r.w / 2, y0] },
            { d: x1 - (r.x + r.w), n: [1, 0], t: [0, 1], p: [x1, r.y + r.h / 2] },
            { d: r.x - x0, n: [-1, 0], t: [0, -1], p: [x0, r.y + r.h / 2] },
            { d: y1 - (r.y + r.h), n: [0, 1], t: [-1, 0], p: [r.x + r.w / 2, y1] },
          ].sort((a, b) => a.d - b.d)[0];
          const px = faces.p[0] * S - CX;
          const pz = faces.p[1] * S - CZ;
          const y = floorY(f.level, 1) + WORLD.floorH / 2;
          const [nx, nz] = faces.n;
          const [tx, tz] = faces.t;
          c.setLookAt(px + nx * 6.8 + tx * 3.2, y - 0.6, pz + nz * 6.8 + tz * 3.2, px - nx * 0.6 + tx * 0.6, y, pz - nz * 0.6 + tz * 0.6, true);
        }
      }
      if (props.focus.view === 'rear') c.setLookAt(5.4, 0.7, 11.2, -0.6, 2.7, 0.6, true);
      if (props.focus.view === 'corner') c.setLookAt(13.5, 7.5, -12, 1.2, 2.8, 1.0, true);
    } else if (props.focus.kind === 'building') {
      const [ox, oz] = sh(1.5);
      const mid = top * 0.45;
      const far = props.exploded ? 1.45 : 1; // 분해하면 높아지므로 더 멀리서
      c.setLookAt(12.5 * far + ox, mid + (6.2 + top * 0.2) * far, -13.5 * far + oz, ox, mid, oz, true);
    } else if (props.focus.kind === 'floor') {
      const y = floorY(props.focus.level, ex);
      const [ox, oz] = sh(1.1);
      c.setLookAt(6.8 + ox, y + 7, -8 + oz, ox, y, oz, true);
    } else {
      const id = props.focus.id;
      const f = props.floors.find((fl) => fl.rooms.some((r) => r.id === id));
      const r = f?.rooms.find((rr) => rr.id === id);
      if (f && r) {
        const y = floorY(f.level, ex);
        const [ox, oz] = sh(0.9);
        const x = (r.x + r.w / 2) * S - CX + ox;
        const z = (r.y + r.h / 2) * S - CZ + oz;
        c.setLookAt(x + 4.6, y + 5.2, z - 6, x, y, z, true);
      }
    }
    void explode;
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // 스크롤 단계: 진행도로 정한 카메라 길(캠퍼스 위 → IT관 북동쪽 하강 → 3/4 외관)을 부드럽게 따라간다
  const frame = useMemo(() => (props.campus ? campusFrame(props.campus) : null), [props.campus]);
  const keys = useMemo(() => {
    const front = currentDataset() === DEFAULT_DATASET
      ? { pos: new THREE.Vector3(10.5, 0.45, -13.2), tgt: new THREE.Vector3(1.4, 3.5, -0.6) }
      : genericFrame(props.floors);
    if (!frame) return [front];
    // 넓은 화면: 오른쪽 사이드 패널(캠퍼스 전기·먼저 확인) 자리를 비우고 지도를 남은 영역 가운데에 둔다(조금 멀리, 오른쪽을 겨냥 = 지도는 왼쪽으로)
    const side = typeof window !== 'undefined' && window.innerWidth > 900;
    const d = Math.max(frame.size.z / 0.72, frame.size.x / (0.72 * 1.6)) * (side ? 0.98 : 0.86);
    const c0 = frame.center.clone().add(new THREE.Vector3(side ? frame.size.x * 0.11 : 0, 0, 0));
    return [
      { pos: c0.clone().add(new THREE.Vector3(0, d * 0.94, d * 0.34)), tgt: c0 },
      { pos: new THREE.Vector3(22, 34, -46), tgt: new THREE.Vector3(0, 2, 0) },
      front,
    ];
  }, [frame]);
  const cur = useRef<{ pos: THREE.Vector3; tgt: THREE.Vector3 } | null>(null);
  const wasFree = useRef(true);
  useEffect(() => { if (cc.current) cc.current.mouseButtons.wheel = 0; }, []); // 휠은 쓰지 않음(캠퍼스 ↔ IT관 이동은 클릭·버튼)
  useFrame((_, dt) => {
    const c = cc.current;
    if (c && props.onAzimuth) props.onAzimuth(((-c.azimuthAngle * 180) / Math.PI + 360) % 360); // 카메라가 +Z(남)에서 볼 때 azimuth 0 = 북쪽을 봄
    const sp = props.scroll;
    if (!c || !sp) return;
    const p = sp.current;
    const free = p >= FREE_AT;
    if (free) {
      if (!wasFree.current) {
        // 스크롤로 내려와 자유 조작이 시작되면 3/4 외관 구도로 마저 옮겨 준다(빠르게 내려오면 중간에서 멈추지 않게)
        c.enabled = true; wasFree.current = true;
        const f = keys[keys.length - 1];
        if (props.focus.kind === 'ext' && props.focus.view === 'front') c.setLookAt(f.pos.x, f.pos.y, f.pos.z, f.tgt.x, f.tgt.y, f.tgt.z, true);
      }
      return;
    }
    if (wasFree.current) {
      c.enabled = false; wasFree.current = false;
      const pos = new THREE.Vector3(); const tgt = new THREE.Vector3();
      c.getPosition(pos); c.getTarget(tgt);
      cur.current = { pos, tgt };
    }
    // 0 → 0.35 → 0.7(이후 고정)
    const stops = keys.length === 3 ? [0, 0.35, 0.7] : [0];
    let i = 0;
    while (i < stops.length - 2 && p > stops[i + 1]) i++;
    const a = keys[Math.min(i, keys.length - 1)];
    const b = keys[Math.min(i + 1, keys.length - 1)];
    const t = stops.length > 1 ? sstep(stops[i], stops[i + 1], p) : 1;
    const want = { pos: a.pos.clone().lerp(b.pos, t), tgt: a.tgt.clone().lerp(b.tgt, t) };
    const k = cur.current!;
    const f = 1 - Math.exp(-dt * 5);
    k.pos.lerp(want.pos, f); k.tgt.lerp(want.tgt, f);
    c.setLookAt(k.pos.x, k.pos.y, k.pos.z, k.tgt.x, k.tgt.y, k.tgt.z, false);
  });
  return <CameraControls ref={cc} makeDefault minDistance={2} maxDistance={30} smoothTime={0.6} />;
}

function Scene(props: SceneProps) {
  const pal = props.pal ?? { ...SCENE.dark, mode: 'dark' as Mode };
  const explode = useExplode(props.exploded);
  const shown = props.floors;
  const ext = props.mode === 'exterior';
  const fade = useRef(ext ? 1 : 0);
  useFrame((_, dt) => { fade.current += ((ext ? 1 : 0) - fade.current) * Math.min(1, dt * 3.2); });
  // HUD: 검정 무대 + 지수 안개(캠퍼스 단계는 멀리 보므로 안개를 거의 끈다)
  const campusO = useRef(props.scroll && props.campus ? campusOpacity(props.scroll.current) : 0);
  const { scene } = useThree();
  useFrame(() => {
    const o = props.scroll && props.campus ? campusOpacity(props.scroll.current) : 0;
    campusO.current = o;
    if (scene.fog instanceof THREE.FogExp2) scene.fog.density = pal.fog * (1 - o) + 0.0012 * o;
  });
  const sky = useMemo(() => skyAt(props.hour % 24), [props.hour]);
  return (
    <>
      <color attach="background" args={[pal.stage]} />
      <fogExp2 key={pal.mode} attach="fog" args={[pal.stage, pal.fog]} />
      <ambientLight intensity={pal.ambient} />
      <directionalLight position={[6, 14, 8]} intensity={pal.dir} />
      {/* 다크: 주황 점광원 몇 개(무드). 라이트: 끔 */}
      {pal.point > 0 && (
        <>
          <pointLight position={[-6, 3, -5]} color="#ff7300" intensity={pal.point} distance={18} decay={2} />
          <pointLight position={[7, 5, 4]} color="#ff7300" intensity={pal.point} distance={18} decay={2} />
          <pointLight position={[0, 9, -8]} color="#ff7300" intensity={pal.point / 2} distance={16} decay={2} />
        </>
      )}
      {/* 캠퍼스 지도에서 IT관 자리는 이 3D 모델이 차지한다 → 캠퍼스 단계에서 모델을 누르면 IT관(102) 클릭 = 하강 */}
      <group
        onClick={(e) => {
          if (canPickRooms(props) || !props.onCampusPick) return;
          const me = props.campus?.buildings.find((b) => b.code === '102');
          if (!me) return;
          e.stopPropagation(); props.onCampusPick(me);
        }}
        onPointerOver={(e) => { if (!canPickRooms(props) && props.onCampusPick) { e.stopPropagation(); document.body.style.cursor = 'pointer'; } }}
        onPointerOut={() => { if (!canPickRooms(props)) document.body.style.cursor = ''; }}>
        <group>
          {shown.map((f) => <FloorGroup key={f.level} floor={f} props={props} explode={explode} fade={fade} />)}
        </group>
        {/* IT관(pnu)은 사진을 옮긴 절차적 외관, 다른 현장은 도면 외곽 상자 외관 */}
        {currentDataset() === DEFAULT_DATASET ? (
          <Exterior floors={props.floors} usage={props.usage} hour={props.hour} norm={props.norm} alertRooms={props.activeAlerts}
            sky={sky} fade={fade} onPickRoom={props.onPickRoom} canPick={() => canPickRooms(props)} mode={pal.mode} />
        ) : (
          <GenericExterior floors={props.floors} usage={props.usage} hour={props.hour} norm={props.norm} alertRooms={props.activeAlerts}
            sky={sky} fade={fade} onPickRoom={props.onPickRoom} canPick={() => canPickRooms(props)} mode={pal.mode} />
        )}
      </group>
      {/* 지면: 검정 원판 + 희미한 격자(계측 무대) + 바닥 조준 원 */}
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} onClick={(e) => { if ((!props.scroll || props.scroll.current >= FREE_AT) && e.delta <= 4) { e.stopPropagation(); props.onClearSelection?.(); } }}>
        <circleGeometry args={[60, 64]} />
        <meshBasicMaterial color={pal.stage} />
      </mesh>
      <gridHelper key={pal.mode} args={[60, 120, pal.grid, pal.grid]} position={[0, -0.01, 0]}
        onUpdate={(g) => { const m = g.material as THREE.Material; m.transparent = true; m.opacity = 0.1; }} />
      <GroundRing color={pal.edge} />
      <Labels props={props} explode={explode} />
      {props.campus && props.campusStatus && props.overlay && (
        <Campus campus={props.campus} status={props.campusStatus} visible={campusO} overlay={props.overlay} onPick={(b) => props.onCampusPick?.(b)} mode={pal.mode} />
      )}
      <CameraRig props={props} explode={explode} />
      {props.bloom && pal.mode === 'dark' && (
        <EffectComposer>
          <Bloom luminanceThreshold={0.55} luminanceSmoothing={0.25} intensity={1.15} mipmapBlur />
        </EffectComposer>
      )}
    </>
  );
}

/** 바닥 조준 원(눈금): 건물 둘레 시안 원 + 짧은 눈금 */
function GroundRing({ color }: { color: string }) {
  const geo = useMemo(() => {
    const pts: number[] = [];
    const R = 7.4;
    for (let i = 0; i < 128; i++) {
      const a0 = (i / 128) * Math.PI * 2, a1 = ((i + 1) / 128) * Math.PI * 2;
      pts.push(Math.cos(a0) * R, 0, Math.sin(a0) * R, Math.cos(a1) * R, 0, Math.sin(a1) * R);
      if (i % 4 === 0) { const r2 = i % 16 === 0 ? R - 0.45 : R - 0.2; pts.push(Math.cos(a0) * R, 0, Math.sin(a0) * R, Math.cos(a0) * r2, 0, Math.sin(a0) * r2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    return g;
  }, []);
  return (
    <lineSegments geometry={geo} position={[0, 0.005, 0]}>
      <lineBasicMaterial color={color} transparent opacity={0.35} />
    </lineSegments>
  );
}

/** 캠퍼스 지도 안 IT관 내부(층·방·라벨)만. 조명·배경·카메라는 지도 장면 것을 쓴다(/v2 자세히 보기). fade = 외관 불투명도(0이면 내부가 보임)
 *  shell = 외관(창 색 = 방 사용량)도 함께 올린다. 외관/내부 전환은 fade만 바꾼다(외관은 fade가 0이면 사라진다) */
export function Interior(props: SceneProps & { fade: React.MutableRefObject<number>; shell?: boolean; rear?: boolean }) {
  const explode = useExplode(props.exploded);
  const pal = props.pal ?? { ...SCENE.dark, mode: 'dark' as Mode };
  // 바닥 판 = 층 외곽들을 감싸는 사각형 + 여백 1.5
  const pad = useMemo(() => {
    const pts = props.floors.flatMap((f) => [...f.outline, ...(f.outline2 ?? [])]).map(([x, y]) => [x * S - CX, y * S - CZ]);
    const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
    const [x0, x1, z0, z1] = [Math.min(...xs) - 1.5, Math.max(...xs) + 1.5, Math.min(...zs) - 1.5, Math.max(...zs) + 1.5];
    const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
    return { geo, edges: new THREE.EdgesGeometry(geo), x: (x0 + x1) / 2, z: (z0 + z1) / 2 };
  }, [props.floors]);
  // 카메라: 지도의 CameraControls(makeDefault)를 그대로 움직인다. 건물 전체 → 층 → 방 (북동쪽에서)
  const controls = useThree((s) => s.controls) as CameraControls | null;
  useEffect(() => {
    const c = controls;
    if (!c) return;
    const ex = props.exploded ? WORLD.explode : 1;
    const r = props.selectedRoom ? props.floors.flatMap((f) => f.rooms.map((x) => ({ x, f }))).find((v) => v.x.id === props.selectedRoom) : null;
    if (r) {
      const y = floorY(r.f.level, ex);
      const x = (r.x.x + r.x.w / 2) * S - CX, z = (r.x.y + r.x.h / 2) * S - CZ;
      void c.setLookAt(x + 4.6, y + 5.2, z - 6, x, y, z, true);
    } else if (props.selectedFloor !== null) {
      const y = floorY(props.selectedFloor, ex);
      void c.setLookAt(11, y + 10, -13, 0, y, 0, true); // 지도 화면은 넓어서 /itgwan 층 구도보다 조금 멀리
    } else if (props.rear) {
      void c.setLookAt(5.4 * 1.6, 0.7 + 2, 11.2 * 1.6, -0.6, 2.7, 0.6, true); // 뒤(필로티) — 구 3D 'rear' 구도를 지도 화면에 맞게 조금 멀리
    } else {
      const top = floorY(10, ex), mid = top * 0.45, far = props.exploded ? 1.45 : 1;
      void c.setLookAt(12.5 * far, mid + (6.2 + top * 0.2) * far, -13.5 * far, 0, mid, 0, true);
    }
  }, [controls, props.selectedRoom, props.selectedFloor, props.exploded, props.floors, props.rear]);
  const sky = useMemo(() => skyAt(props.hour % 24), [props.hour]);
  const pickWin = () => props.fade.current > 0.5; // 외관이 보일 때만 창을 눌러 방 고르기
  return (
    <>
      <group>
        {props.floors.map((f) => <FloorGroup key={f.level} floor={f} props={props} explode={explode} fade={props.fade} />)}
      </group>
      {props.shell && (currentDataset() === DEFAULT_DATASET ? (
        <Exterior floors={props.floors} usage={props.usage} hour={props.hour} norm={props.norm} alertRooms={props.activeAlerts}
          sky={sky} fade={props.fade} onPickRoom={props.onPickRoom} canPick={pickWin} mode={pal.mode} />
      ) : (
        <GenericExterior floors={props.floors} usage={props.usage} hour={props.hour} norm={props.norm} alertRooms={props.activeAlerts}
          sky={sky} fade={props.fade} onPickRoom={props.onPickRoom} canPick={pickWin} mode={pal.mode} />
      ))}
      {/* 바닥: 건물 둘레만 작은 사각 판 + 테두리. 캠퍼스 지면은 다른 건물과 함께 사라진다 */}
      <mesh rotation-x={-Math.PI / 2} position={[pad.x, -0.02, pad.z]} geometry={pad.geo}>
        <meshBasicMaterial color={pal.mode === 'dark' ? '#0c1116' : '#e8ecef'} />
      </mesh>
      <lineSegments position={[pad.x, -0.01, pad.z]} rotation-x={-Math.PI / 2} geometry={pad.edges}>
        <lineBasicMaterial color={pal.edge} transparent opacity={0.35} />
      </lineSegments>
      <Labels props={props} explode={explode} />
    </>
  );
}

export default function Building3D(props: SceneProps) {
  const pal = useScene();
  return (
    <Canvas shadows={props.shadows} dpr={[1, 1.75]} camera={{ position: [10.5, 0.45, -13.2], fov: 40, near: 0.4, far: 1600 }}
      gl={{ antialias: true, preserveDrawingBuffer: true }} onPointerMissed={(e) => { if (e.type === 'click' && (!props.scroll || props.scroll.current >= FREE_AT)) props.onClearSelection?.(); }}>
      <Scene {...props} pal={pal} />
    </Canvas>
  );
}
