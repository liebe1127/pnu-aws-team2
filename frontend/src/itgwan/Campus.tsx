'use client';
// 부산대 캠퍼스 지도(첫 화면): OSM 건물 윤곽 extrude + 도로 띠 + 공식 캠퍼스맵 번호 배지. IT관(102)은 실제 3D 모델로 대신한다.
// 좌표: campus.json = IT관 중심 m (x=동, y=북) → 월드 1단위 = 7 m(IT관 모델 축척), 북 = -Z.
// IT관 모델은 축에 맞춰 두고 캠퍼스 쪽을 돌려(IT관 실제 방위 약 14°) 맞춘다.
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { C, MAP, SCENE, WORLD, type Mode } from './tokens';

type Kind = 'alert' | 'data' | 'plain';

export interface CampusBuilding {
  code: string | null; name: string; zone: number | null; levels: number | null; poly: number[][];
  /** 부속 건물(703-1 등)의 본관 번호. guess = 윤곽이 실제가 아니라 위치 추정(점선 윤곽·배지로 구분) */
  annex_of?: string; guess?: boolean;
}
export interface CampusFile { source: string; bounds: number[]; buildings: CampusBuilding[]; roads: { w: number; kind: string; pts: number[][] }[] }
export interface CampusStatus { data: Set<string>; alerts: Map<string, string> } // 사용량 데이터가 있는 건물 코드 / 이상 건물 코드 → 설명

export const M = 7; // 1 월드 단위 = 7 m
export const ROT = Math.atan2(16, 64); // IT관 긴 축 기울기(동쪽 끝이 남쪽으로 약 14°)

const toLocal = (x: number, y: number) => new THREE.Vector2(x / M, y / M); // Shape 평면(→ rotateX 후 Z = -y)
const heightOf = (b: CampusBuilding) => ((b.levels ?? 0) > 0 ? b.levels! * 3.6 : 12) / M;

/** 캠퍼스 좌표(m) → 월드(회전 포함) */
export function campusToWorld(x: number, y: number, h = 0) {
  const v = new THREE.Vector3(x / M, h, -y / M);
  return v.applyAxisAngle(new THREE.Vector3(0, 1, 0), ROT);
}
export function campusFrame(c: CampusFile) {
  const [x0, y0, x1, y1] = c.bounds;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => campusToWorld(x, y));
  const box = new THREE.Box3().setFromPoints(corners);
  return { center: box.getCenter(new THREE.Vector3()), size: box.getSize(new THREE.Vector3()) };
}

export default function Campus({ campus, status, visible, overlay, onPick, mode = 'dark', withSelf = false, colorOf, floorsOf }: {
  campus: CampusFile; status: CampusStatus; visible: React.MutableRefObject<number>; // 0~1 불투명도
  overlay: React.RefObject<HTMLDivElement | null>; onPick: (b: CampusBuilding) => void; mode?: Mode;
  /** true면 IT관(102)도 다른 건물처럼 윤곽으로 그린다(IT관 3D 모델이 없는 단독 지도) */
  withSelf?: boolean;
  /** 건물별 색(파랑→노랑→빨강 등). 주면 그 색을 건물 자체에 칠한다. null이면 기본 색 */
  colorOf?: (b: CampusBuilding) => string | null;
  /** 건물별 지상 층수(부산대 데이터). 주면 IT관 모델과 같은 층 높이(WORLD.floorH)로 쌓고, 모르는 건물은 4층 */
  floorsOf?: (b: CampusBuilding) => number | null;
}) {
  const hOf = (b: CampusBuilding) => {
    if (!floorsOf) return heightOf(b);
    const n = floorsOf(b) ?? b.levels ?? 4;
    return Math.max(1, n) * WORLD.floorH;
  };
  const PM = SCENE[mode].map;
  const others = useMemo(() => campus.buildings.filter((b) => (withSelf || b.code !== '102') && b.poly.length >= 4), [campus, withSelf]);
  // 건물: 세 묶음(일반·데이터 있음·이상)으로 병합. 삼각형 → 건물 찾기는 꼭짓점 오프셋 표로
  const groups = useMemo(() => {
    const out: { geo: THREE.BufferGeometry; edges: THREE.EdgesGeometry; owners: { end: number; b: CampusBuilding }[]; color: Kind }[] = [];
    const kinds: [Kind, (b: CampusBuilding) => boolean][] = [
      ['alert', (b) => !!b.code && status.alerts.has(b.code)],
      ['data', (b) => !!b.code && status.data.has(b.code) && !status.alerts.has(b.code)],
      ['plain', (b) => !b.code || (!status.data.has(b.code) && !status.alerts.has(b.code))],
    ];
    for (const [color, pick] of kinds) {
      const list = others.filter(pick);
      const geos: THREE.BufferGeometry[] = [];
      const owners: { end: number; b: CampusBuilding }[] = [];
      let n = 0;
      for (const b of list) {
        const shape = new THREE.Shape(b.poly.map(([x, y]) => toLocal(x, y)));
        const g = new THREE.ExtrudeGeometry(shape, { depth: hOf(b), bevelEnabled: false });
        g.rotateX(-Math.PI / 2);
        const ng = g.index ? g.toNonIndexed() : g;
        n += ng.attributes.position.count;
        owners.push({ end: n, b });
        geos.push(ng);
      }
      if (!geos.length) continue;
      const geo = mergeGeometries(geos, false)!;
      geos.forEach((g) => g.dispose());
      geo.rotateY(ROT);
      // 지도처럼 평평한 음영: 지붕 = 기본색, 벽 = 방향에 따라 조금 어둡게(조명·하늘색 영향 없이 지도 톤 유지)
      const nrm = geo.attributes.normal;
      const col = new Float32Array(nrm.count * 3);
      const base = new THREE.Color(color === 'data' ? PM.buildingData : PM.building);
      const tint = new THREE.Color();
      let oi = 0;
      for (let i = 0; i < nrm.count; i++) {
        const ny = nrm.getY(i);
        const k = ny > 0.5 ? 1 : 0.8 + 0.08 * (nrm.getX(i) * 0.6 - nrm.getZ(i) * 0.8);
        if (!colorOf) { col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k; continue; }
        while (oi < owners.length - 1 && i >= owners[oi].end) oi++;
        const c = colorOf(owners[oi].b);
        tint.set(c ?? base);
        col[i * 3] = tint.r * k; col[i * 3 + 1] = tint.g * k; col[i * 3 + 2] = tint.b * k;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      out.push({ geo, owners, color, edges: new THREE.EdgesGeometry(geo, 25) });
    }
    return out;
  }, [others, status, colorOf, floorsOf, PM]); // eslint-disable-line react-hooks/exhaustive-deps
  // 도로: 폴리라인 → 평평한 띠(삼각형 2개씩) 하나의 지오메트리
  const ribbons = (list: { w: number; pts: number[][] }[], extra: number) => {
    const pos: number[] = [];
    for (const r of list) {
      const hw = (Math.max(1.6, r.w) + extra) / 2 / M;
      for (let i = 0; i < r.pts.length - 1; i++) {
        const a = new THREE.Vector2(r.pts[i][0] / M, -r.pts[i][1] / M);
        const b = new THREE.Vector2(r.pts[i + 1][0] / M, -r.pts[i + 1][1] / M);
        const d = b.clone().sub(a).normalize();
        const n = new THREE.Vector2(-d.y, d.x).multiplyScalar(hw);
        const p = [a.clone().add(n), a.clone().sub(n), b.clone().add(n), b.clone().sub(n)];
        for (const k of [0, 1, 2, 2, 1, 3]) pos.push(p[k].x, 0, p[k].y);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.rotateY(ROT);
    return g;
  };
  const FOOT = new Set(['footway', 'path', 'pedestrian', 'elevator', 'steps', 'cycleway']);
  const roads = useMemo(() => ribbons(campus.roads, 0), [campus]); // eslint-disable-line react-hooks/exhaustive-deps
  const casing = useMemo(() => ribbons(campus.roads.filter((r) => !FOOT.has(r.kind)), 2.4), [campus]); // eslint-disable-line react-hooks/exhaustive-deps
  const mats = useMemo(() => ({
    // HUD: 건물 = 거의 투명한 가산 혼합 덩어리 + 시안 윤곽선(이상 건물은 마젠타)
    // colorOf가 있으면 색은 꼭짓점 색(건물별)이 정하므로 재질은 흰색, 일반 혼합(가산 혼합이면 색이 날아간다)
    b: groups.map((x) => new THREE.MeshBasicMaterial({ color: colorOf ? '#ffffff' : x.color === 'alert' ? C.alert : x.color === 'data' ? PM.buildingData : PM.building, vertexColors: true, transparent: true,
      blending: mode === 'dark' && !colorOf ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false })),
    e: groups.map((x) => new THREE.LineBasicMaterial({ color: x.color === 'alert' && !colorOf ? C.alert : PM.edge, transparent: true, depthWrite: false })),
    road: new THREE.MeshBasicMaterial({ color: PM.road, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    casing: new THREE.MeshBasicMaterial({ color: PM.roadEdge, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    ground: new THREE.MeshBasicMaterial({ color: PM.ground, transparent: true }),
    ring: new THREE.MeshBasicMaterial({ color: PM.me, transparent: true, depthWrite: false, toneMapped: false }),
  }), [groups, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { groups.forEach((g) => { g.geo.dispose(); g.edges.dispose(); }); roads.dispose(); casing.dispose(); }, [groups, roads, casing]);
  // 부속 건물(위치 추정)은 실선 대신 점선 윤곽을 따로 덧그린다
  const annexEdges = useMemo(() => {
    const list = others.filter((b) => b.annex_of);
    if (!list.length) return null;
    const gs = list.map((b) => {
      const g = new THREE.ExtrudeGeometry(new THREE.Shape(b.poly.map(([x, y]) => toLocal(x, y))), { depth: hOf(b), bevelEnabled: false });
      g.rotateX(-Math.PI / 2);
      const e = new THREE.EdgesGeometry(g, 25);
      g.dispose();
      return e;
    });
    const m = mergeGeometries(gs, false)!;
    gs.forEach((g) => g.dispose());
    m.rotateY(ROT);
    return m;
  }, [others, floorsOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const annexMat = useMemo(() => new THREE.LineDashedMaterial({ color: PM.edge, dashSize: 0.18, gapSize: 0.12, transparent: true, depthWrite: false }), [PM]);
  useEffect(() => () => { annexEdges?.dispose(); }, [annexEdges]);

  const frame = useMemo(() => campusFrame(campus), [campus]);
  // 번호 배지: 번호 있는 건물만, 우선순위(102 > 이상 > 데이터 있음 > 나머지)로 겹치면 뒤의 것을 숨긴다
  const badges = useMemo(() => {
    const list = campus.buildings.filter((b) => b.code).map((b) => {
      const cx = b.poly.reduce((s, p) => s + p[0], 0) / b.poly.length;
      const cy = b.poly.reduce((s, p) => s + p[1], 0) / b.poly.length;
      const top = b.code === '102' ? 7.2 : hOf(b) + 0.4;
      const pr = b.code === '102' ? 0 : status.alerts.has(b.code!) ? 1 : status.data.has(b.code!) ? 2 : 3;
      return { b, pos: b.code === '102' ? new THREE.Vector3(0, top, 0) : campusToWorld(cx, cy, top), pr };
    });
    return list.sort((a, b) => a.pr - b.pr);
  }, [campus, status, floorsOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const els = useRef<(HTMLElement | null)[]>([]);
  useEffect(() => {
    const root = overlay.current;
    if (!root) return;
    const box = document.createElement('div');
    box.className = 'cmp-badges';
    els.current = badges.map(({ b }) => {
      const e = document.createElement('span');
      const z = b.zone ?? 1;
      e.className = `cmp-badge${b.code === '102' ? ' me' : ''}${b.annex_of ? ' annex' : ''}`; // 주의 건물은 태그가 아니라 건물 색으로 표시
      e.style.setProperty('--zone', MAP.zone[z] ?? PM.ink); // 구역 색은 배지 왼쪽 띠로만
      e.textContent = b.code!;
      e.setAttribute('aria-label', `${b.code} ${b.name || ''}`.trim());
      // 번호에 마우스를 올리면 건물 이름(예: 102 → IT관), 누르면 건물 클릭과 같다(지도 창에서만 배지가 마우스를 받음 — CSS)
      e.addEventListener('mouseenter', () => badgeTip(b, e));
      e.addEventListener('mouseleave', () => untipRef.current());
      e.addEventListener('click', (ev) => { ev.stopPropagation(); onPickRef.current(b); });
      box.appendChild(e);
      return e;
    });
    root.appendChild(box);
    return () => { box.remove(); };
  }, [badges, overlay, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const annexNote = (b: CampusBuilding) => {
    if (!b.annex_of) return '';
    const p = campus.buildings.find((x) => x.code === b.annex_of);
    return `${b.annex_of}${p?.name ? ` ${p.name}` : ''} 부속 · 위치 추정 · `;
  };
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const untipRef = useRef<() => void>(() => {});
  /** 배지 위 툴팁: 번호 + 건물 이름 + 상태 */
  const badgeTip = (b: CampusBuilding, badge: HTMLElement) => {
    const root = overlay.current;
    const el = root?.querySelector<HTMLElement>('.cmp-tip');
    if (!root || !el) return;
    const note = b.code && status.alerts.get(b.code);
    el.innerHTML = '';
    const head = document.createElement('b');
    head.textContent = `${b.code ? b.code + ' ' : ''}${b.name || '이름 없는 건물'}`;
    const sub = document.createElement('span');
    sub.textContent = annexNote(b) + (note ? `${note} · ` : '') + (b.code && status.data.has(b.code) ? '클릭하면 확대 + 건물 카드' : '사용량 데이터 없음 · 클릭하면 건물 카드');
    el.append(head, sub);
    const r = badge.getBoundingClientRect(), o = root.getBoundingClientRect();
    el.style.display = 'block';
    el.style.transform = `translate(${(r.right - o.left + 8).toFixed(0)}px, ${(r.top - o.top - 4).toFixed(0)}px)`;
  };

  const { camera, size } = useThree();
  const grp = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const v = new THREE.Vector3();
  const shownPrev = useRef<Set<number>>(new Set()); // 지난 프레임에 보이던 배지(흔들림 방지)
  useEffect(() => { shownPrev.current = new Set(); }, [badges]);
  useFrame(({ clock }) => {
    const o = visible.current;
    if (grp.current) grp.current.visible = o > 0.01;
    mats.b.forEach((m, i) => { m.opacity = o * (groups[i].color === 'alert' || (colorOf && groups[i].color === 'data') ? 0.9 : mode === 'light' ? 0.85 : 0.4); });
    mats.e.forEach((m, i) => { m.opacity = o * (groups[i].color === 'plain' ? (mode === 'light' ? 0.5 : 0.35) : 0.75); });
    annexMat.opacity = o * 0.9;
    mats.road.opacity = o; mats.casing.opacity = o; mats.ground.opacity = o;
    const t = clock.elapsedTime;
    if (ring.current) {
      const k = (t * 0.6) % 1;
      ring.current.scale.setScalar(1 + k * 1.6);
      mats.ring.opacity = o * (1 - k) * (mode === 'light' ? 1 : 0.9) + (mode === 'light' ? o * 0.25 : 0); // 라이트 바탕에서도 보이게 바닥 불투명도
    }
    // 배지: 화면 투영 + 겹침 숨김(앞 순위가 자리를 차지).
    // 흔들림 방지: ① 지난 프레임에 보이던 배지를 먼저 놓고, 조금(겹침 판정 70%) 겹쳐도 그대로 둔다 → 경계에서 켜졌다 꺼졌다 하지 않음
    //            ② 위치는 정수 픽셀로(소수점 이동이 글자를 미세하게 떨게 했다) ③ 값이 바뀔 때만 DOM을 고친다
    // 같은 프레임의 카메라로 투영: 컨트롤이 방금 옮긴 카메라의 역행렬(matrixWorldInverse)은 렌더 직전에야 갱신된다.
    // 그대로 쓰면 번호표가 한 프레임 늦게 따라와 회전·이동 중 달랑거렸다 → 여기서 먼저 갱신
    camera.updateMatrixWorld();
    const taken: number[][] = [];
    const show = o > 0.35;
    const opacity = String(Math.min(1, (o - 0.35) / 0.3));
    const next = new Set<number>();
    const place = (i: number, keep: boolean) => {
      const e = els.current[i];
      if (!e) return;
      v.copy(badges[i].pos).project(camera);
      // 반올림하지 않는다(정수 픽셀 반올림이 회전 중 1px씩 튀는 떨림을 만들었다). 소수 위치는 translate3d로 GPU가 부드럽게 그린다
      const x = (v.x * 0.5 + 0.5) * size.width;
      const y = (-v.y * 0.5 + 0.5) * size.height;
      const k = keep ? 0.7 : 1;
      const w = (i === 0 ? 30 : 24) * k, hgt = 16 * k;
      const hit = !show || v.z > 1 || x < 0 || y < 0 || x > size.width || y > size.height || taken.some(([a, b]) => Math.abs(a - x) < w && Math.abs(b - y) < hgt);
      if (hit) { if (e.style.display !== 'none') e.style.display = 'none'; return; }
      taken.push([x, y]); next.add(i);
      if (e.style.display) e.style.display = '';
      if (e.style.opacity !== opacity) e.style.opacity = opacity;
      const tf = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) translate(-50%, -50%)`;
      if (e.style.transform !== tf) e.style.transform = tf;
    };
    badges.forEach((_, i) => { if (shownPrev.current.has(i)) place(i, true); });
    badges.forEach((_, i) => { if (!shownPrev.current.has(i)) place(i, false); });
    shownPrev.current = next;
  });

  const tip = (e: ThreeEvent<PointerEvent>, gi: number) => {
    const el = overlay.current?.querySelector<HTMLElement>('.cmp-tip');
    if (!el || e.faceIndex == null || visible.current < 0.5) return;
    const vi = e.faceIndex * 3;
    const b = groups[gi].owners.find((x) => vi < x.end)?.b;
    if (!b) return;
    e.stopPropagation();
    const note = b.code && status.alerts.get(b.code);
    el.innerHTML = '';
    const head = document.createElement('b');
    head.textContent = `${b.code ? b.code + ' ' : ''}${b.name || '이름 없는 건물'}`;
    el.appendChild(head);
    const sub = document.createElement('span');
    // colorOf가 있으면 첫 화면 지도 창(클릭 = 확대 + 오른쪽 분석)
    sub.textContent = b.code === '102' && !colorOf ? '클릭하면 IT관으로 줌인'
      : annexNote(b) + (note ? `${note} · ` : '') + (b.code && status.data.has(b.code) ? (colorOf ? '클릭하면 확대 + 건물 카드' : '클릭하면 대시보드에서 원인 조사') : '사용량 데이터 없음 · 클릭하면 건물 카드');
    el.appendChild(sub);
    el.style.display = 'block';
    el.style.transform = `translate(${e.nativeEvent.offsetX + 14}px, ${e.nativeEvent.offsetY + 14}px)`;
    document.body.style.cursor = b.code === '102' || (b.code && status.data.has(b.code)) ? 'pointer' : 'default';
    (el as HTMLElement & { _b?: CampusBuilding })._b = b;
  };
  untipRef.current = () => untip();
  const untip = () => {
    const el = overlay.current?.querySelector<HTMLElement>('.cmp-tip');
    if (el) el.style.display = 'none';
    document.body.style.cursor = '';
  };

  return (
    <group ref={grp}>
      <mesh rotation-x={-Math.PI / 2} position={[frame.center.x, -0.08, frame.center.z]} material={mats.ground} renderOrder={-2}>
        <planeGeometry args={[frame.size.x * 8, frame.size.z * 8]} />{/* 비스듬히·멀리 봐도 바탕 가장자리가 안 보이게 넓게 */}
      </mesh>
      <mesh geometry={casing} material={mats.casing} position={[0, 0.02, 0]} renderOrder={-1} />
      <mesh geometry={roads} material={mats.road} position={[0, 0.03, 0]} renderOrder={-1} />
      {groups.map((g, i) => (
        <mesh key={i} geometry={g.geo} material={mats.b[i]} castShadow receiveShadow
          onPointerMove={(e) => tip(e, i)} onPointerOut={untip}
          onClick={(e) => { if (visible.current < 0.5 || e.faceIndex == null) return; e.stopPropagation(); const b = g.owners.find((x) => e.faceIndex! * 3 < x.end)?.b; if (b) onPick(b); }} />
      ))}
      {groups.map((g, i) => <lineSegments key={`e${i}`} geometry={g.edges} material={mats.e[i]} raycast={() => null} />)}
      {annexEdges && <lineSegments geometry={annexEdges} material={annexMat} raycast={() => null} position={[0, 0.01, 0]} onUpdate={(l) => l.computeLineDistances()} />}
      {/* IT관(102) 강조 펄스 */}
      <mesh ref={ring} visible={!withSelf && !colorOf} rotation-x={-Math.PI / 2} position={[0, 0.02, 0]} material={mats.ring}>
        <ringGeometry args={[6.2, 6.6, 64]} />
      </mesh>
    </group>
  );
}
