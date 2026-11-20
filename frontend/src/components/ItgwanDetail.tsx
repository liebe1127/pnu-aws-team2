'use client';
// 캠퍼스 지도 "3D 자세히 보기"(/v2): 다른 건물은 사라지고 IT관 층·방(가상 데이터)을 지도 안에서 본다.
// 방별 사용량·이상 목록은 자세히 보기를 처음 열 때만 불러온다(평소 지도에는 외관만).
import { useEffect, useMemo, useState } from 'react';
import { loadWeek, mockUsage, type Floor, type Usage } from '@/itgwan/data';
import { dateAt, DOW } from '@/itgwan/analysis';
import { fetchAnomalies, fetchRoom, hourIndex, loadRange, RANGE, weekSpan, ymd, type TwinAnomaly, type TwinRoomDetail } from '@/itgwan/twin';

/** 방 데이터가 있어 자세히 보기를 열 수 있는 건물(지금은 IT관만) */
export const DETAIL_CODES = new Set(['102']);

export interface DetailData { usage: Usage; anomaly: TwinAnomaly | null; hour0: number }

/** 대표 이상(API 첫 항목)이 있는 주의 방별 시간 사용량. API가 안 되면 화면 자체 가상 데이터 */
export function useDetailData(on: boolean, floors: Floor[] | null) {
  const [data, setData] = useState<DetailData | null>(null);
  useEffect(() => {
    if (!on || data || !floors) return;
    let dead = false;
    (async () => {
      await loadRange();
      const an = (await fetchAnomalies().catch(() => []))[0] ?? null;
      const date = an?.start ?? RANGE.max;
      const span = weekSpan(date);
      const live = await loadWeek(span.start, span.days).catch(() => null);
      const usage = live ?? mockUsage(floors);
      const h0 = an?.hour ?? 14; // 이상이 정한 시각(새벽 묶음 = 2시), 없으면 14시(수업 시간)
      const h = live ? hourIndex(usage.start, date, h0) : h0;
      if (!dead) setData({ usage, anomaly: live ? an : null, hour0: Math.max(0, Math.min(usage.hours - 1, h)) });
    })();
    return () => { dead = true; };
  }, [on, data, floors]);
  return data;
}

/** 이상 방들: 묶음이면 rooms 전부, 아니면 room_id 하나 */
export const alertRoomsOf = (an: TwinAnomaly | null | undefined) => new Set(an ? (an.rooms?.length ? an.rooms : [an.room_id]) : []);

/** 지금 시각에 이상이 진행 중인가(이상 기간 = start~end 날짜) */
export function alertAt(an: TwinAnomaly | null, u: Usage, hour: number) {
  if (!an) return false;
  const d = ymd(dateAt(u, hour));
  return d >= an.start.slice(0, 10) && d <= an.end.slice(0, 10);
}

const fmt = (v: number, d = 1) => v.toLocaleString('ko-KR', { maximumFractionDigits: d });

export function DetailHud({ floors, data, hour, setHour, exploded, setExploded, floor, setFloor, room, setRoom, onExit }: {
  floors: Floor[]; data: DetailData | null; hour: number; setHour: (h: number) => void;
  exploded: boolean; setExploded: (v: boolean) => void; floor: number | null; setFloor: (f: number | null) => void;
  room: string | null; setRoom: (id: string | null) => void; onExit: () => void;
}) {
  const u = data?.usage;
  const when = u ? dateAt(u, hour) : null;
  const date = when ? ymd(when) : '';
  const info = useMemo(() => {
    for (const f of floors) { const r = f.rooms.find((x) => x.id === room); if (r) return { r, f }; }
    return null;
  }, [floors, room]);
  const [detail, setDetail] = useState<TwinRoomDetail | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    setDetail(null); setErr(false);
    if (!room || !date || u?.source === '가상') return;
    let dead = false;
    fetchRoom(room, date).then((d) => { if (!dead) setDetail(d); }).catch(() => { if (!dead) setErr(true); });
    return () => { dead = true; };
  }, [room, date, u?.source]);
  const kw = room && u ? u.rooms[room]?.[hour] ?? 0 : 0;
  const s = detail?.summary;

  return (
    <div className="cmp-detail" role="region" aria-label="IT관 3D 자세히 보기">
      <header>
        <b>IT관 3D</b><small>방별 전기 · 가상 데이터</small>
        <button className="cmp-back" onClick={onExit}>캠퍼스로 돌아가기</button>
      </header>
      {!u ? <p className="cmp-d-msg" role="status">방별 사용량을 불러오는 중…</p> : (
        <>
          <label className="cmp-d-time">
            <span>{when ? `${when.getMonth() + 1}/${when.getDate()}(${DOW[(when.getDay() + 6) % 7]}) ${when.getHours()}시` : ''}{u.source === '가상' ? ' · 오프라인 예시' : ''}</span>
            <input type="range" min={0} max={u.hours - 1} value={hour} onChange={(e) => setHour(Number(e.target.value))} aria-label="시각" />
          </label>
          <div className="cmp-d-floors" role="group" aria-label="층">
            <button className={floor === null ? 'on' : ''} onClick={() => { setFloor(null); setRoom(null); }}>전체</button>
            {floors.map((f) => (
              <button key={f.level} className={floor === f.level ? 'on' : ''} onClick={() => { setFloor(f.level); setRoom(null); }}>{f.label}</button>
            ))}
          </div>
          <label className="cmp-d-check"><input type="checkbox" checked={exploded} onChange={(e) => setExploded(e.target.checked)} /> 층 펼치기</label>
          <p className="cmp-d-note">방 색·높이 = 그 시각 사용량 · 방을 누르면 정보{data?.anomaly ? ` · 빨강 = 이상(${data.anomaly.title})` : ''}</p>
          {info && (
            <div className="cmp-d-room">
              <div className="cmp-d-room-h"><b>{info.r.label} {info.r.name}</b><button onClick={() => setRoom(null)} aria-label="방 선택 해제">×</button></div>
              <small>{info.f.label} · {info.r.use}</small>
              <div className="cmp-d-tiles">
                <div><small>이 시각</small><b>{fmt(kw, 2)} kWh</b></div>
                <div><small>그날 합계</small><b>{s ? `${fmt(s.day_kwh)} kWh` : '–'}</b></div>
                <div><small>평소 대비</small><b>{s?.vs_usual_pct != null ? `${s.vs_usual_pct > 0 ? '+' : ''}${fmt(s.vs_usual_pct)}%` : '–'}</b></div>
                <div><small>수업</small><b>{s?.class_hours != null ? `${fmt(s.class_hours)}시간` : '–'}</b></div>
              </div>
              {detail?.month && <p className="cmp-d-note">{Number(String(detail.month.month).slice(-2))}월 {fmt(detail.month.kwh, 0)} kWh · 같은 용도 중앙값 {fmt(detail.month.peers_median_kwh, 0)} kWh</p>}
              {err && <p className="cmp-d-note">방 상세를 불러오지 못했습니다</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
