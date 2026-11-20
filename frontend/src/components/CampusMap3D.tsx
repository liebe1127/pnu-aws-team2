'use client';

import { Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Canvas } from '@react-three/fiber';
import { Edges, Html, OrbitControls, useTexture } from '@react-three/drei';
import * as THREE from 'three';
import { GROUND_D, GROUND_W, placeAll, type Placement } from '@/lib/campus-layout';
import { colorOf, HEAT_GRADIENT, levelOf, LEVEL_COLOR, LEVEL_LABEL, pctColor, PCT_RANGE, SELECTED_COLOR, type Level } from '@/lib/campus-status';
import { codeOf } from '@/lib/campus';
import type { BuildingMeta } from '@/lib/types';

interface Item extends Placement {
  name: string;
  level: Level;
  value?: number;
  kwh?: number;
}

function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** 장전캠 지도를 바닥에 깔되, 건물 상자가 돋보이도록 살짝 옅게 */
function Ground() {
  const tex = useTexture('/campus-map.png');
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[GROUND_W, GROUND_D]} />
      <meshBasicMaterial map={tex} toneMapped={false} color="#E6EAF0" />
    </mesh>
  );
}

function Building({
  it,
  selected,
  hovered,
  onHover,
  onPick,
}: {
  it: Item;
  selected: boolean;
  hovered: boolean;
  onHover: (code: string | null) => void;
  onPick?: (name: string) => void;
}) {
  const warn = it.level === 'warn';
  const unknown = it.level === 'unknown';
  const lift = hovered ? 0.35 : 0;
  // 상태값이 있으면 '예상 대비 %'를 초록→노랑→빨강 연속색으로, 없으면(미조회) 회색
  const fill = !unknown && it.value !== undefined ? pctColor(it.value) : colorOf(it.level);
  return (
    <group position={[it.x, 0, it.z]}>
      <mesh
        position={[0, it.h / 2 + lift, 0]}
        castShadow
        onPointerOver={(e) => {
          e.stopPropagation();
          onHover(it.code);
          document.body.style.cursor = onPick ? 'pointer' : 'default';
        }}
        onPointerOut={() => {
          onHover(null);
          document.body.style.cursor = 'auto';
        }}
        onClick={(e) => {
          e.stopPropagation();
          onPick?.(it.name);
        }}
      >
        <boxGeometry args={[it.w, it.h, it.d]} />
        <meshStandardMaterial color={fill} roughness={0.85} metalness={0}
          transparent={unknown} opacity={unknown ? 0.45 : 1} />
        {/* 미조회 = 옅은 상자 + 점선 테두리 (정상과 구분) */}
        <Edges color={selected ? SELECTED_COLOR : warn ? '#9A4A0E' : unknown ? '#9AA3AF' : '#6B7685'} lineWidth={selected ? 3 : 1}
          dashed={unknown} dashSize={0.6} gapSize={0.5} />
      </mesh>
      <Html position={[0, it.h + lift + 0.5, 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
        <span className={`b3d-code ${warn ? 'warn' : ''} ${selected ? 'sel' : ''}`}>{it.code}</span>
      </Html>
      {hovered && (
        <Html position={[0, it.h + lift + 2.4, 0]} center zIndexRange={[40, 30]} style={{ pointerEvents: 'none' }}>
          <div className="b3d-tip">
            <b>{it.name}</b>
            <span>
              {it.code} · {LEVEL_LABEL[it.level]}
              {it.value !== undefined && !unknown ? ` · 예상 대비 ${it.value > 0 ? '+' : ''}${it.value.toFixed(1)}%` : ''}
              {it.kwh !== undefined ? ` · ${Math.round(it.kwh).toLocaleString('ko-KR')} kWh` : ''}
            </span>
          </div>
        </Html>
      )}
    </group>
  );
}

export default function CampusMap3D({
  data,
  buildings,
  selected,
  onPick,
  height = 560,
  fallback,
  toolbar,
}: {
  /** campus_map 위젯 data: {building_code, name, level, value, kwh} */
  data: Record<string, unknown>[];
  buildings: BuildingMeta[];
  /** 선택된 건물 이름 */
  selected?: string;
  onPick?: (name: string) => void;
  height?: number;
  /** WebGL 을 쓸 수 없을 때 대신 보여 줄 화면 */
  fallback?: ReactNode;
  /** 지도 오른쪽 위 버튼 자리(예: 확대) */
  toolbar?: ReactNode;
}) {
  const [gl, setGl] = useState<boolean | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  useEffect(() => setGl(hasWebGL()), []);

  const items: Item[] = useMemo(() => {
    const byCode = new Map(data.map((d) => [codeOf(d), d]));
    const list = buildings.map((b) => ({ ...b, building_code: codeOf(b) }));
    return placeAll(list as (BuildingMeta & { building_code: string })[]).map((p) => {
      const d = byCode.get(p.code);
      const meta = list.find((b) => b.building_code === p.code);
      return {
        ...p,
        name: String(d?.name ?? meta?.name ?? p.code),
        level: levelOf(d?.level),
        value: typeof d?.value === 'number' ? d.value : undefined,
        kwh: typeof d?.kwh === 'number' ? d.kwh : undefined,
      };
    });
  }, [data, buildings]);

  const counts = useMemo(() => {
    const c = { normal: 0, warn: 0, unknown: 0 };
    items.forEach((i) => (c[i.level] += 1));
    return c;
  }, [items]);

  const unmatched = buildings.length > 0 && items.length === 0;

  if (gl === false) return <>{fallback ?? <p className="muted">이 브라우저에서는 3D 지도를 표시할 수 없습니다.</p>}</>;

  return (
    <div className="map3d" style={{ height }}>
      {gl && (
        <Canvas flat dpr={[1, 2]} camera={{ position: [0, 275, 180], fov: 35, near: 1, far: 1200 }}>
          <color attach="background" args={['#F3F6FA']} />
          <ambientLight intensity={1.15} />
          <directionalLight position={[-80, 160, 90]} intensity={1.6} />
          <Suspense fallback={null}>
            <Ground />
          </Suspense>
          {items.map((it) => (
            <Building
              key={it.code}
              it={it}
              selected={selected === it.name}
              hovered={hover === it.code}
              onHover={setHover}
              onPick={onPick}
            />
          ))}
          <OrbitControls
            makeDefault
            target={[0, 0, 0]}
            minDistance={60}
            maxDistance={480}
            minPolarAngle={0}
            maxPolarAngle={Math.PI / 2.4}
            enableDamping
          />
        </Canvas>
      )}
      <div className="map3d-legend" aria-label="상태 범례">
        <span><i style={{ background: LEVEL_COLOR.warn }} />주의 건물 <b>{counts.warn}</b>곳</span>
        <span><i style={{ background: LEVEL_COLOR.normal }} />정상 <b>{counts.normal}</b></span>
        <span className="heat" title="건물 색 = 이상일의 기온·학사일정 보정 예상 대비 사용량">
          <small>{PCT_RANGE[0]}%</small><em style={{ background: HEAT_GRADIENT }} /><small>+{PCT_RANGE[1]}%↑</small>
        </span>
        {counts.unknown > 0 && (
          <span title="이번 응답에 상태값이 없는 건물 (정상으로 세지 않음)">
            <i style={{ background: LEVEL_COLOR.unknown, outline: '1px dashed #9AA3AF' }} />미조회 <b>{counts.unknown}</b>
          </span>
        )}
      </div>
      {toolbar && <div className="map3d-tools">{toolbar}</div>}
      {unmatched && (
        <p className="map3d-empty">이 데이터의 건물 번호가 부산대 지도와 맞지 않아 건물을 표시하지 못했습니다 (building_code 가 지도 번호여야 합니다).</p>
      )}
      <p className="map3d-hint">드래그 회전 · 휠 확대 · 건물을 누르면 조사 · 위치는 지도 위 번호 기준의 가상 배치</p>
    </div>
  );
}
