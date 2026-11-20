'use client';
// IT관 외관(절차적 모델). 외관 사진 6장(2026-11-20)을 보고 형태를 옮김 — 사진 자체는 앱에 넣지 않는다(차량 번호판).
//  - 1~4층 포디엄: 정면(북쪽) 유리 커튼월(2행 격자, 하늘 반사), 정면에서 볼 때 왼쪽(=동쪽) 아래 짙은 회색 현관 캐노피 + 간판
//  - 5~10층 타워: 포디엄보다 좁음, 베이지 석재 + 세로 띠창(정면·뒷면 16열), 동쪽 면 꼭대기 '102 IT관'(정면 왼쪽 면), 옥상 설비 프레임
//  - 뒤(남쪽): 1층 필로티(석재 기둥), 2~4층 석재 벽 속 큰 유리면 + 사선 테두리
//  - 서쪽 끝면(뒤에서 볼 때 왼쪽): 흰 격자 프레임 발코니
// 시그니처: 창 = 그 시각 방 사용량 조명(따뜻한 빛), 이상 방 창은 빨갛게 맥동.
import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Floor, Room, Usage } from './data';
import { NON_METERED, TOWER_FROM } from './data';
import { C, WORLD } from './tokens';
import type { SkyState } from './sky';

const S = WORLD.scale;
const CX = 50 * S;
const CZ = 20 * S;
const H = WORLD.floorH;

interface Box { x0: number; x1: number; z0: number; z1: number } // 월드 좌표
function boxOf(f: Floor): Box {
  const xs = f.outline.map((p) => p[0]);
  const ys = f.outline.map((p) => p[1]);
  return { x0: Math.min(...xs) * S - CX, x1: Math.max(...xs) * S - CX, z0: Math.min(...ys) * S - CZ, z1: Math.max(...ys) * S - CZ };
}
const yOf = (level: number) => (level - 1) * H; // 층 바닥 높이(지상)

type Face = 'N' | 'S' | 'E' | 'W';
interface Win { pos: THREE.Vector3; w: number; h: number; face: Face; room: string | null; dark: boolean }

/** 외벽 한 면의 창 위치와, 그 창 뒤에 있는 방(외곽에 닿은 방) */
function facadeWindows(floor: Floor, b: Box, face: Face, cols: number, rowsPerFloor: number, opts: { from?: number; to?: number; wFrac: number; hFrac: number }) {
  const out: Win[] = [];
  const along = face === 'N' || face === 'S';
  const a0 = along ? b.x0 : b.z0;
  const a1 = along ? b.x1 : b.z1;
  const from = a0 + (a1 - a0) * (opts.from ?? 0);
  const to = a0 + (a1 - a0) * (opts.to ?? 1);
  const step = (to - from) / cols;
  const eps = 0.012;
  const plan = (v: number, isX: boolean) => (v + (isX ? CX : CZ)) / S; // 월드→평면
  for (let c = 0; c < cols; c++) {
    const a = from + step * (c + 0.5);
    // 창 뒤의 방: 해당 면에서 3평면단위(≈2 m) 안에 닿고, 창 위치를 포함하는 방
    const pa = plan(a, along);
    let room: Room | undefined;
    for (const r of floor.rooms) {
      if (NON_METERED.includes(r.type)) continue;
      const inSpan = along ? pa >= r.x && pa <= r.x + r.w : pa >= r.y && pa <= r.y + r.h;
      if (!inSpan) continue;
      const touch = face === 'N' ? r.y - plan(b.z0, false) : face === 'S' ? plan(b.z1, false) - (r.y + r.h)
        : face === 'W' ? r.x - plan(b.x0, true) : plan(b.x1, true) - (r.x + r.w);
      if (touch < 3) { room = r; break; }
    }
    for (let k = 0; k < rowsPerFloor; k++) {
      const y = yOf(floor.level) + H * ((k + 0.5) / rowsPerFloor);
      const p = face === 'N' ? new THREE.Vector3(a, y, b.z0 - eps) : face === 'S' ? new THREE.Vector3(a, y, b.z1 + eps)
        : face === 'W' ? new THREE.Vector3(b.x0 - eps, y, a) : new THREE.Vector3(b.x1 + eps, y, a);
      out.push({ pos: p, w: step * opts.wFrac, h: (H / rowsPerFloor) * opts.hFrac, face, room: room?.id ?? null, dark: !room || room.type === '기계·설비' });
    }
  }
  return out;
}

function stoneTexture() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#E4DED4'; // 사진: 밝은 베이지-그레이 석재
  g.fillRect(0, 0, 256, 256);
  // 약한 얼룩(석재 결)
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(${150 + Math.random() * 60},${140 + Math.random() * 50},${125 + Math.random() * 40},0.10)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = '#D2CABE'; // 줄눈은 약하게
  g.lineWidth = 1.5;
  for (const v of [0, 128]) { g.beginPath(); g.moveTo(v, 0); g.lineTo(v, 256); g.stroke(); g.beginPath(); g.moveTo(0, v); g.lineTo(256, v); g.stroke(); }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function textTexture(lines: { text: string; size: number; weight?: number }[], w: number, h: number, color = '#F4F6F8', bg = 'transparent') {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const g = cv.getContext('2d')!;
  if (bg !== 'transparent') { g.fillStyle = bg; g.fillRect(0, 0, w, h); }
  g.fillStyle = color;
  g.textBaseline = 'middle';
  let y = h / (lines.length + 1);
  for (const l of lines) {
    g.font = `${l.weight ?? 600} ${l.size}px "Noto Sans KR", sans-serif`;
    g.fillText(l.text, 12, y);
    y += h / (lines.length + 1);
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface ExteriorProps {
  floors: Floor[]; usage: Usage; hour: number; norm: number; alertRooms: Set<string>; sky: SkyState;
  fade: React.MutableRefObject<number>; // 1 = 보임, 0 = 사라짐(내부 보기)
  onPickRoom: (id: string) => void;
}

const WARM = new THREE.Color('#FFC27A');
const TEAL = new THREE.Color('#2B6175');
const ALERT = new THREE.Color(C.alert);

export default function Exterior(p: ExteriorProps) {
  const pod = p.floors.find((f) => f.level === 3) ?? p.floors[0];
  const tow = p.floors.find((f) => f.level === 7) ?? pod;
  const PB = boxOf(pod);
  const TB = boxOf(tow);
  const podTop = yOf(TOWER_FROM);
  const towTop = yOf(11);

  // ---------- 재질(외관 전체 페이드용으로 공유) ----------
  const mats = useMemo(() => {
    const stone = new THREE.MeshStandardMaterial({ map: stoneTexture(), roughness: 0.88, metalness: 0.0, envMapIntensity: 0.25, color: '#E9E3DA' });
    const stoneDark = new THREE.MeshStandardMaterial({ color: '#3B4148', roughness: 0.7 });
    const backing = new THREE.MeshStandardMaterial({ color: '#16212B', roughness: 0.9 });
    // 하늘을 비추는 유리(환경맵 = 하늘 돔 큐브맵)
    const glass = new THREE.MeshPhysicalMaterial({ color: '#7FA5BF', roughness: 0.05, metalness: 0.9, transparent: true, opacity: 0.4, clearcoat: 1, envMapIntensity: 1.1, depthWrite: false });
    const frame = new THREE.MeshStandardMaterial({ color: '#ECEAE4', roughness: 0.6 });
    const metal = new THREE.MeshStandardMaterial({ color: '#7D858C', roughness: 0.5, metalness: 0.6 });
    const win = new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true });
    const sign = new THREE.MeshBasicMaterial({ map: textTexture([{ text: 'IT관 (Information Technology Building)', size: 34 }], 820, 70), transparent: true, toneMapped: false });
    const name = new THREE.MeshBasicMaterial({ map: textTexture([{ text: '102  IT관', size: 56, weight: 500 }], 360, 90, '#F7F5F0'), transparent: true });
    return { stone, stoneDark, backing, glass, frame, metal, win, sign, name };
  }, []);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);

  // ---------- 창(인스턴스) ----------
  const wins = useMemo(() => {
    const all: Win[] = [];
    for (const f of p.floors) {
      if (f.level < 1) continue;
      if (f.level >= TOWER_FROM) {
        const b = boxOf(f);
        all.push(...facadeWindows(f, TB.x0 === b.x0 ? b : TB, 'N', 16, 1, { from: 0.04, to: 0.96, wFrac: 0.27, hFrac: 0.92 }));
        all.push(...facadeWindows(f, TB.x0 === b.x0 ? b : TB, 'S', 16, 1, { from: 0.04, to: 0.96, wFrac: 0.27, hFrac: 0.92 }));
        all.push(...facadeWindows(f, TB, 'E', 6, 1, { from: 0.08, to: 0.92, wFrac: 0.27, hFrac: 0.92 }));
      } else {
        // 정면 커튼월: 층마다 2행, 현관 캐노피 자리(서쪽 22%) 1층은 비움
        all.push(...facadeWindows(f, PB, 'N', 20, 2, { from: 0, to: f.level <= 2 ? 0.76 : 1, wFrac: 0.96, hFrac: 0.94 }));
        if (f.level >= 2) {
          // 뒷면 큰 유리면(가운데~동쪽)
          all.push(...facadeWindows(f, PB, 'S', 10, 2, { from: 0.42, to: 0.93, wFrac: 0.95, hFrac: 0.93 }));
          // 뒷면 서쪽 석재 벽의 띠창(서쪽 끝 실습실 등)
          all.push(...facadeWindows(f, PB, 'S', 6, 1, { from: 0.02, to: 0.4, wFrac: 0.3, hFrac: 0.78 }));
          // 서·동 옆면 띠창
          all.push(...facadeWindows(f, PB, 'E', 3, 1, { from: 0.2, to: 0.8, wFrac: 0.28, hFrac: 0.8 }));
          all.push(...facadeWindows(f, PB, 'W', 4, 1, { from: 0.12, to: 0.88, wFrac: 0.28, hFrac: 0.8 }));
        }
      }
    }
    return all;
  }, [p.floors, PB, TB]);

  const inst = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = inst.current;
    if (!m) return;
    const o = new THREE.Object3D();
    wins.forEach((w, i) => {
      o.position.copy(w.pos);
      o.rotation.set(0, w.face === 'N' ? Math.PI : w.face === 'S' ? 0 : w.face === 'E' ? Math.PI / 2 : -Math.PI / 2, 0);
      o.scale.set(w.w, w.h, 1);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
      m.setColorAt(i, new THREE.Color(0, 0, 0));
    });
    m.instanceMatrix.needsUpdate = true;
  }, [wins]);

  // 창 색 = 하늘 반사(낮일수록) + 방 사용량 조명(밤일수록 잘 보임)
  const base = useRef<THREE.Color[]>([]);
  useEffect(() => {
    const m = inst.current;
    if (!m) return;
    const reflTop = p.sky.top.clone().multiplyScalar(0.55 + 0.35 * p.sky.daylight);
    const reflLow = p.sky.horizon.clone().multiplyScalar(0.45 + 0.4 * p.sky.daylight);
    const lightGain = 0.35 + 2.2 * (1 - p.sky.daylight);
    base.current = wins.map((w) => {
      let c: THREE.Color;
      if (w.pos.y < podTop && (w.face === 'N' || w.face === 'S')) {
        // 커튼월(사진): 위층은 하늘을 비추고 아래로 갈수록 짙은 청록 유리
        const t = Math.min(1, w.pos.y / podTop);
        c = TEAL.clone().multiplyScalar(0.35 + 0.5 * p.sky.daylight).lerp(reflLow.clone().lerp(reflTop, 0.6), 0.25 + 0.65 * t);
      } else {
        const tH = Math.min(1, w.pos.y / towTop);
        c = reflLow.clone().lerp(reflTop, tH).multiplyScalar(0.75);
      }
      const night = 1 - p.sky.daylight;
      if (w.room && !w.dark) {
        const kw = p.usage.rooms[w.room]?.[p.hour] ?? 0;
        const t = Math.min(1, kw / p.norm);
        // 평상시 쓰는 방은 은은하게(밤에도 실루엣), 많이 쓰는 방은 확실히 밝게 → 903 대비 유지
        const soft = 0.11 * THREE.MathUtils.smoothstep(t, 0.04, 0.14); // 실제로 쓰는 방만 은은하게
        const lit = THREE.MathUtils.smoothstep(t, 0.12, 0.55);
        c.add(WARM.clone().multiplyScalar(soft * (0.4 + night) + lit * lightGain));
      } else if (w.room) {
        c.add(new THREE.Color('#7FB4FF').multiplyScalar(0.08 * night)); // 설비실: 아주 약한 상시등
      } else {
        c.add(new THREE.Color('#BFE8D6').multiplyScalar(0.07 * night)); // 복도·계단 코어: 비상등 수준
      }
      return c;
    });
    base.current.forEach((c, i) => m.setColorAt(i, c));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [wins, p.usage, p.hour, p.norm, p.sky]);

  const alertIdx = useMemo(() => wins.map((w, i) => (w.room && p.alertRooms.has(w.room) ? i : -1)).filter((i) => i >= 0), [wins, p.alertRooms]);
  const grp = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    const f = p.fade.current;
    if (grp.current) grp.current.visible = f > 0.01;
    for (const m of Object.values(mats)) {
      const baseOp = m === mats.glass ? 0.42 : 1;
      m.opacity = baseOp * f;
      m.transparent = m === mats.glass || m === mats.win || m === mats.sign || m === mats.name || f < 0.999;
    }
    const m = inst.current;
    if (!m || !alertIdx.length || !base.current.length) return;
    const pulse = 0.5 + 0.5 * Math.sin(clock.elapsedTime * 3.2);
    const gain = 0.6 + 2.4 * pulse * (0.5 + 0.5 * (1 - p.sky.daylight));
    for (const i of alertIdx) m.setColorAt(i, base.current[i].clone().lerp(ALERT.clone().multiplyScalar(gain), 0.85));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  });

  // 석재 텍스처 반복(면 크기에 맞춤)
  useEffect(() => { mats.stone.map!.repeat.set(6, 8); }, [mats]);

  const cols = useMemo(() => {
    const out: number[] = [];
    const n = 9;
    for (let i = 0; i < n; i++) out.push(PB.x0 + 0.35 + (i * (PB.x1 - PB.x0 - 0.7)) / (n - 1));
    return out;
  }, [PB]);
  const pw = PB.x1 - PB.x0;
  const pd = PB.z1 - PB.z0;
  const tw = TB.x1 - TB.x0;
  const td = TB.z1 - TB.z0;

  return (
    <group ref={grp}>
      {/* ---- 포디엄 2~4층 덩어리(석재). 정면은 커튼월이라 안쪽 어두운 배경판 ---- */}
      <mesh position={[(PB.x0 + PB.x1) / 2, (H + podTop) / 2, (PB.z0 + PB.z1) / 2]} material={mats.stone} castShadow receiveShadow>
        <boxGeometry args={[pw, podTop - H, pd]} />
      </mesh>
      <mesh position={[(PB.x0 + PB.x1) / 2, podTop / 2, PB.z0 - 0.004]} material={mats.backing}>
        <planeGeometry args={[pw, podTop]} />
      </mesh>
      {/* 정면 유리 외피(반사 막) */}
      <mesh position={[(PB.x0 + PB.x1) / 2, podTop / 2, PB.z0 - 0.03]} rotation={[0, Math.PI, 0]} material={mats.glass}>
        <planeGeometry args={[pw, podTop]} />
      </mesh>
      {/* 뒷면 큰 유리면의 배경판 + 사선 테두리 */}
      <mesh position={[PB.x0 + pw * 0.675, (H + podTop) / 2, PB.z1 + 0.004]} material={mats.backing}>
        <planeGeometry args={[pw * 0.53, podTop - H - 0.04]} />
      </mesh>
      <mesh position={[PB.x0 + pw * 0.3, podTop - 0.18, PB.z1 + 0.06]} rotation={[0, 0, 0.07]} material={mats.stone} castShadow>
        <boxGeometry args={[pw * 0.62, 0.05, 0.12]} />
      </mesh>
      <mesh position={[PB.x0 + pw * 0.3, H + 0.3, PB.z1 + 0.06]} rotation={[0, 0, -0.05]} material={mats.stone}>
        <boxGeometry args={[pw * 0.62, 0.05, 0.12]} />
      </mesh>
      {/* ---- 1층: 정면 쪽 유리 로비 덩어리 + 뒤쪽 필로티(기둥 사이 주차) ---- */}
      <mesh position={[(PB.x0 + PB.x1) / 2, H / 2, PB.z0 + pd * 0.22]} material={mats.backing}>
        <boxGeometry args={[pw * 0.98, H, pd * 0.44]} />
      </mesh>
      {cols.map((x, i) => (
        <group key={i}>
          <mesh position={[x, H / 2, PB.z1 - 0.18]} material={mats.stone} castShadow>
            <boxGeometry args={[0.16, H, 0.16]} />
          </mesh>
          <mesh position={[x, H / 2, PB.z0 + pd * 0.55]} material={mats.stone}>
            <boxGeometry args={[0.16, H, 0.16]} />
          </mesh>
        </group>
      ))}
      {/* 현관 캐노피(정면 왼쪽 아래, 짙은 회색) + 간판 */}
      <mesh position={[PB.x1 - pw * 0.12, H * 1.05, PB.z0 - 0.28]} material={mats.stoneDark} castShadow>
        <boxGeometry args={[pw * 0.21, H * 2.1, 0.5]} />
      </mesh>
      <mesh position={[PB.x1 - pw * 0.12, H * 1.85, PB.z0 - 0.535]} rotation={[0, Math.PI, 0]} material={mats.sign}>
        <planeGeometry args={[pw * 0.19, 0.16]} />
      </mesh>
      {/* 포디엄 옥상 테두리 */}
      <mesh position={[(PB.x0 + PB.x1) / 2, podTop + 0.03, (PB.z0 + PB.z1) / 2]} material={mats.stone}>
        <boxGeometry args={[pw + 0.04, 0.06, pd + 0.04]} />
      </mesh>

      {/* ---- 타워 5~10층(석재) ---- */}
      <mesh position={[(TB.x0 + TB.x1) / 2, (podTop + towTop) / 2, (TB.z0 + TB.z1) / 2]} material={mats.stone} castShadow receiveShadow>
        <boxGeometry args={[tw, towTop - podTop, td]} />
      </mesh>
      {/* 동쪽 면 꼭대기 '102 IT관'(정면 사진 왼쪽 면) */}
      <mesh position={[TB.x1 + 0.01, towTop - 0.32, TB.z0 + td * 0.25]} rotation={[0, Math.PI / 2, 0]} material={mats.name}>
        <planeGeometry args={[0.9, 0.22]} />
      </mesh>
      {/* 서쪽 끝면 흰 격자 프레임 발코니 */}
      {Array.from({ length: 7 }, (_, k) => (
        <mesh key={`fh${k}`} position={[TB.x0 - 0.16, podTop + k * H, (TB.z0 + TB.z1) / 2]} material={mats.frame} castShadow>
          <boxGeometry args={[0.32, 0.06, td * 0.86]} />
        </mesh>
      ))}
      {Array.from({ length: 5 }, (_, k) => (
        <mesh key={`fv${k}`} position={[TB.x0 - 0.3, (podTop + towTop) / 2, TB.z0 + td * (0.07 + 0.215 * k)]} material={mats.frame} castShadow>
          <boxGeometry args={[0.06, towTop - podTop, 0.06]} />
        </mesh>
      ))}
      {/* 옥상 설비 프레임 */}
      <mesh position={[(TB.x0 + TB.x1) / 2, towTop + 0.03, (TB.z0 + TB.z1) / 2]} material={mats.stone}>
        <boxGeometry args={[tw + 0.04, 0.08, td + 0.04]} />
      </mesh>
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => (
        <mesh key={`p${sx}${sz}`} position={[(TB.x0 + TB.x1) / 2 + sx * tw * 0.3, towTop + 0.22, (TB.z0 + TB.z1) / 2 + sz * td * 0.3]} material={mats.metal}>
          <boxGeometry args={[0.04, 0.4, 0.04]} />
        </mesh>
      )))}
      {[-1, 1].map((sz) => (
        <mesh key={`r${sz}`} position={[(TB.x0 + TB.x1) / 2, towTop + 0.42, (TB.z0 + TB.z1) / 2 + sz * td * 0.3]} material={mats.metal}>
          <boxGeometry args={[tw * 0.62, 0.04, 0.04]} />
        </mesh>
      ))}
      {[-1, 0, 1].map((k) => (
        <mesh key={`u${k}`} position={[(TB.x0 + TB.x1) / 2 + k * tw * 0.18, towTop + 0.16, (TB.z0 + TB.z1) / 2]} material={mats.metal}>
          <boxGeometry args={[tw * 0.12, 0.22, td * 0.4]} />
        </mesh>
      ))}

      {/* ---- 창(사용량 조명) ---- */}
      <instancedMesh ref={inst} args={[undefined, undefined, wins.length]} material={mats.win}
        onClick={(e) => { const w = e.instanceId !== undefined ? wins[e.instanceId] : null; if (w?.room) { e.stopPropagation(); p.onPickRoom(w.room); } }}>
        <planeGeometry args={[1, 1]} />
      </instancedMesh>
    </group>
  );
}
