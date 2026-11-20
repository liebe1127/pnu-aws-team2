'use client';
// WebGL이 없을 때 캠퍼스 단계 2D 지도(SVG): 건물 윤곽 + 도로 + 번호. 북 = 위.
import type { CampusBuilding, CampusFile, CampusStatus } from './Campus';
import { C, MAP } from './tokens';
import { useScene } from './sceneTheme';

export default function CampusPlan({ campus, status, onPick }: { campus: CampusFile; status: CampusStatus; onPick: (b: CampusBuilding) => void }) {
  const T = useScene();
  const M = T.map;
  const [x0, y0, x1, y1] = campus.bounds;
  const pts = (p: number[][]) => p.map(([x, y]) => `${x.toFixed(1)},${(-y).toFixed(1)}`).join(' ');
  const clickable = (b: CampusBuilding) => b.code === '102' || !!(b.code && status.data.has(b.code));
  const fill = (b: CampusBuilding) =>
    b.code === '102' ? M.me : b.code && status.alerts.has(b.code) ? C.alert : b.code && status.data.has(b.code) ? M.buildingData : M.building;
  return (
    <div className="cmp-plan">
      <svg viewBox={`${x0 - 20} ${-y1 - 20} ${x1 - x0 + 40} ${y1 - y0 + 40}`} role="group" aria-label="부산대학교 장전캠퍼스 지도">
        <rect x={x0 - 20} y={-y1 - 20} width={x1 - x0 + 40} height={y1 - y0 + 40} fill={M.ground} />
        {campus.roads.map((r, i) => (
          <polyline key={i} points={pts(r.pts)} fill="none" stroke={M.road} strokeWidth={Math.max(1.6, r.w)} strokeLinecap="round" strokeLinejoin="round" />
        ))}
        {campus.buildings.map((b, i) => (
          <polygon key={i} points={pts(b.poly)} fill={fill(b)} stroke={b.code === '102' ? M.me : M.edge} strokeOpacity={0.6} strokeWidth={0.8} role={clickable(b) ? 'button' : undefined} tabIndex={clickable(b) ? 0 : undefined}
            aria-label={`${b.code ?? ''} ${b.name} ${b.code === '102' ? 'IT관 진입' : clickable(b) ? '원인 조사' : '사용량 데이터 없음'}`}
            onKeyDown={(e) => { if (clickable(b) && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onPick(b); } }}
            onClick={() => clickable(b) && onPick(b)} style={{ cursor: clickable(b) ? 'pointer' : 'default' }}>
            <title>{`${b.code ? b.code + ' ' : ''}${b.name}`}</title>
          </polygon>
        ))}
        {campus.buildings.filter((b) => b.code).map((b) => {
          const cx = b.poly.reduce((s, p) => s + p[0], 0) / b.poly.length;
          const cy = b.poly.reduce((s, p) => s + p[1], 0) / b.poly.length;
          return (
            <g key={`n${b.code}${cx}`} transform={`translate(${cx.toFixed(1)},${(-cy).toFixed(1)})`} pointerEvents="none">
              <rect x={-11} y={-6} width={22} height={12} fill={T.stage} stroke={b.code === '102' ? M.me : M.edge} strokeWidth={0.6} />
              <rect x={-11} y={-6} width={2} height={12} fill={MAP.zone[b.zone ?? 1] ?? M.ink} />
              <text x={1} fontSize={7} fill={b.code === '102' ? M.me : M.ink} textAnchor="middle" dominantBaseline="central" fontFamily="ui-monospace, monospace">{b.code}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
