'use client';
// WebGL이 없을 때(구형 PC·원격 화면) 3D 대신 보이는 2D 평면도: floorplan.json 방 사각형 + 지금 시각 사용량 색 + 이상 방 빨강
import type { Floor, Usage } from './data';
import { NON_METERED } from './data';
import { C, heatColor } from './tokens';
import { useScene } from './sceneTheme';

export default function Plan2D({ floors, usage, hour, norm, level, selected, alerts, marked, onPick, onClearSelection }: {
  floors: Floor[]; usage: Usage; hour: number; norm: number; level: number; selected: string | null;
  alerts: Set<string>; marked: Set<string>; onPick: (id: string) => void; onClearSelection?: () => void;
}) {
  const T = useScene();
  const f = floors.find((x) => x.level === level) ?? floors[1] ?? floors[0];
  if (!f) return null;
  const xs = f.outline.map((p) => p[0]);
  const ys = f.outline.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return (
    <div className="itg-plan2d">
      <p>{f.label} 평면 (2D)</p>
      <svg viewBox={`${x0 - 1} ${y0 - 1} ${x1 - x0 + 2} ${y1 - y0 + 2}`} role="group" aria-label={`${f.label} 평면도`} onClick={onClearSelection}>
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} fill={T.stage} stroke={T.edge} strokeOpacity={0.5} strokeWidth={0.2} />
        {f.rooms.filter((r) => !NON_METERED.includes(r.type)).map((r) => {
          const kw = usage.rooms[r.id]?.[hour] ?? 0;
          const fill = alerts.has(r.id) ? C.alert : r.type === 'EV' || r.type === '화장실' ? T.core : heatColor(kw / norm, T.mode);
          return (
            <g key={r.id} role="button" tabIndex={0} aria-label={`${r.label} ${r.name} 선택`} aria-pressed={r.id === selected}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(r.id); } }}
              onClick={(e) => { e.stopPropagation(); onPick(r.id); }} style={{ cursor: 'pointer' }}>
              <rect x={r.x + 0.1} y={r.y + 0.1} width={Math.max(0.1, r.w - 0.2)} height={Math.max(0.1, r.h - 0.2)} fill={fill}
                stroke={r.id === selected ? C.mark : marked.has(r.id) ? C.alert : T.stage} strokeWidth={r.id === selected ? 0.35 : 0.15} />
              {r.w > 4 && r.h > 2.5 && <text x={r.x + r.w / 2} y={r.y + r.h / 2} fontSize={1.3} fill="#000" fontFamily="ui-monospace, monospace" textAnchor="middle" dominantBaseline="middle">{r.label}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
