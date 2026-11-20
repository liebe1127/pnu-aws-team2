'use client';
// IT관 3D: 층 슬랩 + 방 블록(사용량 히트맵) + 유리 외피 + 이상 방 맥동 발광 + 층 분해
import { Canvas, useFrame } from '@react-three/fiber';
import { CameraControls, ContactShadows, Environment, Html } from '@react-three/drei';
import { Bloom, EffectComposer, N8AO, Vignette } from '@react-three/postprocessing';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Floor, Room, Usage } from './data';
import { NON_METERED } from './data';
import { C, WORLD, heatColor } from './tokens';
import Exterior from './Exterior';
import { skyAt, type SkyState } from './sky';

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
  focus: { kind: 'building' } | { kind: 'floor'; level: number } | { kind: 'room'; id: string } | { kind: 'ext'; view: 'front' | 'rear' | 'corner' | 'zoom'; room?: string };
  mode: 'exterior' | 'interior';
  onPickRoom: (id: string) => void;
}

function shapeOf(poly: number[][]) {
  const s = new THREE.Shape();
  poly.forEach(([x, y], i) => (i ? s.lineTo(x * S - CX, y * S - CZ) : s.moveTo(x * S - CX, y * S - CZ)));
  s.closePath();
  return s;
}

/** 층 index → 높이. B1(level 0)은 지면 아래. */
function floorY(level: number, exploded: number) {
  const idx = level === 0 ? -1 : level - 1;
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

  return (
    <group ref={g}>
      {slabGeo.map((geo, i) => (
        <mesh key={`s${i}`} geometry={geo} position={[0, 0, 0]} receiveShadow={props.shadows}>
          <meshStandardMaterial color={C.slab} transparent opacity={dim ? 0.18 : 1} />
        </mesh>
      ))}
      {floor.rooms.map((r) => (
        <RoomBlock key={r.id} room={r} props={props} dim={dim} />
      ))}
      {shellGeo.map((geo, i) => (
        <group key={`g${i}`}>
          <mesh geometry={geo}>
            <meshStandardMaterial color={C.glass} transparent opacity={dim ? 0.015 : 0.05} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
          <lineSegments geometry={edges[i]}>
            <lineBasicMaterial color={C.glass} transparent opacity={dim ? 0.06 : 0.35} />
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
  const color = room.type === '외부' ? C.garden : room.type === '복도' ? C.slab : isCore ? C.core : heatColor(t);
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
      if (alert && !dim) {
        const p = 0.5 + 0.5 * Math.sin(clock.elapsedTime * 3.2);
        mat.current.emissive.set(C.alert);
        mat.current.emissiveIntensity = 0.6 + 2.6 * p; // Bloom이 잡는 밝기
      } else if (sel) {
        mat.current.emissive.set(C.accent);
        mat.current.emissiveIntensity = 0.9;
      } else {
        mat.current.emissiveIntensity = 0;
      }
    }
  });

  const pad = 0.12; // 벽 두께 느낌의 여백(평면 단위)
  return (
    <mesh
      ref={mesh}
      position={[(room.x + room.w / 2) * S - CX, 0.1, (room.y + room.h / 2) * S - CZ]}
      scale={[Math.max(0.01, (room.w - pad) * S), 0.05, Math.max(0.01, (room.h - pad) * S)]}
      castShadow={props.shadows}
      onClick={(e) => { if (!metered || dim) return; e.stopPropagation(); props.onPickRoom(room.id); }}
      onPointerOver={(e) => { if (metered && !dim) { e.stopPropagation(); document.body.style.cursor = 'pointer'; } }}
      onPointerOut={() => { document.body.style.cursor = ''; }}
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial ref={mat} color={color} transparent={dim} opacity={dim ? 0.12 : 1} roughness={0.55} metalness={0.05}
        toneMapped={!alert} />
    </mesh>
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
      <Html position={[0, -50, 0]} style={{ display: 'none' }}><span /></Html>
      {props.labels.map(({ room, text }) => {
        const it = idx.get(room);
        if (!it) return null;
        return <FloatingLabel key={room} room={it.r} level={it.level} text={text} explode={explode} alert={props.activeAlerts.has(room)} dim={props.alertRooms.has(room) && !props.activeAlerts.has(room)} />;
      })}
    </>
  );
}

function FloatingLabel({ room, level, text, explode, alert, dim }: { room: Room; level: number; text: string; explode: React.MutableRefObject<number>; alert: boolean; dim?: boolean }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => { if (g.current) g.current.position.y = floorY(level, explode.current) + 0.5; });
  return (
    <group ref={g} position={[(room.x + room.w / 2) * S - CX, 0, (room.y + room.h / 2) * S - CZ]}>
      <Html center distanceFactor={9} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
        <div className={`itg-tag ${alert ? 'alert' : ''} ${dim ? 'dim' : ''}`}>{dim && <i className="tag-dot" />}{text}</div>
      </Html>
    </group>
  );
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
  return <CameraControls ref={cc} makeDefault minDistance={2} maxDistance={30} smoothTime={0.6} />;
}

const SKY_VERT = `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const SKY_FRAG = `uniform vec3 top; uniform vec3 horizon; uniform vec3 ground; varying vec3 vW;
void main(){ float h = normalize(vW).y; vec3 c = h > 0.0 ? mix(horizon, top, pow(min(1.0, h * 1.6), 0.7)) : mix(horizon, ground, min(1.0, -h * 4.0)); gl_FragColor = vec4(c, 1.0); }`;

function SkyDome({ sky, visible }: { sky: SkyState; visible: boolean }) {
  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color() }, horizon: { value: new THREE.Color() }, ground: { value: new THREE.Color('#1a1e22') } },
  }), []);
  useEffect(() => {
    mat.uniforms.top.value.copy(sky.top);
    mat.uniforms.horizon.value.copy(sky.horizon);
    mat.uniforms.ground.value.copy(sky.horizon).multiplyScalar(0.35);
  }, [sky, mat]);
  return <mesh visible={visible} material={mat} renderOrder={-1}><sphereGeometry args={[60, 32, 16]} /></mesh>;
}

function Scene(props: SceneProps) {
  const explode = useExplode(props.exploded);
  const shown = props.floors;
  const ext = props.mode === 'exterior';
  const fade = useRef(ext ? 1 : 0);
  useFrame((_, dt) => { fade.current += ((ext ? 1 : 0) - fade.current) * Math.min(1, dt * 3.2); });
  const sky = useMemo(() => skyAt(props.hour % 24), [props.hour]);
  const sunPos = sky.sunDir.clone().multiplyScalar(30);
  return (
    <>
      <color attach="background" args={[ext ? sky.horizon.getStyle() : C.stage]} />
      <fog attach="fog" args={[ext ? sky.horizon.getStyle() : C.stage, ext ? 30 : 22, ext ? 70 : 48]} />
      <SkyDome sky={sky} visible={ext} />
      <ambientLight intensity={ext ? 0.18 + 0.3 * sky.daylight : 0.45} />
      <hemisphereLight args={[ext ? sky.top : new THREE.Color('#bcd4e6'), ext ? new THREE.Color('#2a2622') : new THREE.Color('#0a0f14'), ext ? 0.25 + 0.6 * sky.daylight : 0.5]} />
      <directionalLight position={ext ? [sunPos.x, sunPos.y, sunPos.z] : [6, 14, 8]} color={ext ? sky.sunColor : '#ffffff'}
        intensity={ext ? sky.sunI : 1.15} castShadow={props.shadows} shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-9} shadow-camera-right={9} shadow-camera-top={9} shadow-camera-bottom={-9} />
      {/* 외관 보조광: 사진처럼 정면(북쪽)도 밝게 — 하늘에서 오는 확산광 근사 */}
      {ext && <directionalLight position={[8, 6, -14]} color={sky.horizon} intensity={0.2 + 0.55 * sky.daylight} />}
      {/* 밤: 달빛 림라이트(북서쪽 위) — 실루엣이 보이게 */}
      {ext && <directionalLight position={[-10, 14, -6]} color="#9DB8E8" intensity={0.4 * (1 - sky.daylight)} />}
      {/* 유리 반사용 환경맵: 하늘 돔을 오프라인으로 큐브맵화(외부 HDR 없음). 시각이 바뀌면 다시 굽는다 */}
      {ext && (
        <Environment key={`env${Math.round((props.hour % 24) * 2)}`} frames={1} resolution={64}>
          <SkyDome sky={sky} visible />
        </Environment>
      )}
      <group>
        {shown.map((f) => <FloorGroup key={f.level} floor={f} props={props} explode={explode} fade={fade} />)}
      </group>
      <Exterior floors={props.floors} usage={props.usage} hour={props.hour} norm={props.norm} alertRooms={props.activeAlerts}
        sky={sky} fade={fade} onPickRoom={props.onPickRoom} />
      {/* 지면: 외관은 아스팔트 + 건물 둘레 보도, 내부는 무대 원판 + 격자 */}
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.02, 0]} receiveShadow={props.shadows}>
        <circleGeometry args={[ext ? 40 : 11, 64]} />
        <meshStandardMaterial color={ext ? '#46494C' : '#0E151C'} roughness={0.95} />
      </mesh>
      {ext && (
        <mesh rotation-x={-Math.PI / 2} position={[0, -0.012, 0]}>
          <planeGeometry args={[12.4, 5.6]} />
          <meshStandardMaterial color="#9A968F" roughness={0.9} />
        </mesh>
      )}
      {ext && <ContactShadows position={[0, -0.005, 0]} scale={16} blur={2.4} far={3} opacity={0.55} resolution={512} frames={1} />}
      {!ext && <gridHelper args={[22, 44, '#1B2733', '#121B24']} position={[0, -0.01, 0]} />}
      <Labels props={props} explode={explode} />
      <CameraRig props={props} explode={explode} />
      {props.bloom && (
        <EffectComposer key={ext ? "fx-ext" : "fx-int"}>
          {ext ? <N8AO aoRadius={0.5} intensity={1.4} distanceFalloff={0.6} halfRes /> : <></>}
          <Bloom luminanceThreshold={0.9} luminanceSmoothing={0.2} intensity={ext ? 0.9 + 0.8 * (1 - sky.daylight) : 1.1} mipmapBlur />
          <Vignette offset={0.3} darkness={ext ? 0.35 : 0.55} />
        </EffectComposer>
      )}
    </>
  );
}

export default function Building3D(props: SceneProps) {
  return (
    <Canvas shadows={props.shadows} dpr={[1, 1.75]} camera={{ position: [10.5, 0.45, -13.2], fov: 40, near: 0.1, far: 140 }}
      gl={{ antialias: true, preserveDrawingBuffer: true }}>
      <Scene {...props} />
    </Canvas>
  );
}
