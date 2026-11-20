'use client';
// 캠퍼스 지도 "3D 자세히 보기"(/v2): 다른 건물은 사라지고 IT관 층·방(가상 데이터)을 지도 안에서 본다.
// 방별 사용량·이상 목록은 자세히 보기를 처음 열 때만 불러온다(평소 지도에는 외관만).
// 왼쪽 카드 = 구 3D 화면(ItgwanApp)의 패널을 옮겨 온 것: 건물 전력·하루 꺾은선, 시간(재생·주 이동), 이상 후보, 층별 사용량, 방 찾기, 방 상세, 색 범례
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadWeek, mockUsage, NON_METERED, type Floor, type Usage } from '@/itgwan/data';
import { buildingAt, buildingDay, dateAt, DOW, peakHour } from '@/itgwan/analysis';
import { addDays, fetchAnomalies, fetchRoom, hourIndex, loadRange, mondayOf, RANGE, weekSpan, ymd, type TwinAnomaly, type TwinRoomDetail } from '@/itgwan/twin';
import { heatGradient, type Mode } from '@/itgwan/tokens';
import { DaySpark, LevelMap, RoomDetail } from '@/itgwan/panels';

/** 방 데이터가 있어 자세히 보기를 열 수 있는 건물(지금은 IT관만) */
export const DETAIL_CODES = new Set(['102']);

/** anomaly = 지금 3D에 빨강으로 보이는 이상(목록에서 고른 것, 처음엔 첫 항목), anomalies = 전체 목록 */
export interface DetailData { usage: Usage; anomaly: TwinAnomaly | null; anomalies: TwinAnomaly[]; hour0: number }

/** 대표 이상(API 첫 항목)이 있는 주의 방별 시간 사용량. API가 안 되면 화면 자체 가상 데이터.
 *  goTo(date, h, an) = 그 날짜가 든 주를 불러와 그날 h시로(an을 주면 그 이상을 강조) */
export function useDetailData(on: boolean, floors: Floor[] | null) {
  const [data, setData] = useState<DetailData | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!on || data || !floors) return;
    let dead = false;
    (async () => {
      await loadRange();
      const list = await fetchAnomalies().catch(() => [] as TwinAnomaly[]);
      const an = list[0] ?? null;
      const date = an?.start ?? RANGE.max;
      const span = weekSpan(date);
      const live = await loadWeek(span.start, span.days).catch(() => null);
      const usage = live ?? mockUsage(floors);
      const h = live ? hourIndex(usage.start, date, 14) : 14; // 그날 14시(수업 시간)
      if (!dead) setData({ usage, anomaly: live ? an : null, anomalies: live ? list : [], hour0: Math.max(0, Math.min(usage.hours - 1, h)) });
    })();
    return () => { dead = true; };
  }, [on, data, floors]);
  const goTo = useCallback(async (date: string, h: number, an?: TwinAnomaly | null) => {
    if (!data || data.usage.source === '가상') return;
    setBusy(true);
    try {
      const span = weekSpan(date);
      const usage = await loadWeek(span.start, span.days);
      const k = hourIndex(usage.start, date < span.start ? span.start : date, h);
      setData({ ...data, usage, anomaly: an === undefined ? data.anomaly : an, hour0: Math.max(0, Math.min(usage.hours - 1, k)) });
    } catch { /* 그 주를 못 불러오면 지금 주 그대로 */ } finally { setBusy(false); }
  }, [data]);
  return { data, goTo, busy };
}

/** 지금 시각에 이상이 진행 중인가(이상 기간 = start~end 날짜) */
export function alertAt(an: TwinAnomaly | null, u: Usage, hour: number) {
  if (!an) return false;
  const d = ymd(dateAt(u, hour));
  return d >= an.start.slice(0, 10) && d <= an.end.slice(0, 10);
}

const fmt = (v: number, d = 1) => v.toLocaleString('ko-KR', { maximumFractionDigits: d });
const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;

export function DetailHud({ floors, data, goTo, busy, norm, mode, view, setView, rear, setRear, hour, setHour, exploded, setExploded, floor, setFloor, room, setRoom, onExit }: {
  floors: Floor[]; data: DetailData | null; goTo: (date: string, h: number, an?: TwinAnomaly | null) => void; busy: boolean;
  norm: number; mode: Mode; view: 'exterior' | 'interior'; setView: (v: 'exterior' | 'interior') => void;
  rear: boolean; setRear: (v: boolean) => void; hour: number; setHour: (h: number) => void;
  exploded: boolean; setExploded: (v: boolean) => void; floor: number | null; setFloor: (f: number | null) => void;
  room: string | null; setRoom: (id: string | null) => void; onExit: () => void;
}) {
  const u = data?.usage;
  const when = u ? dateAt(u, hour) : null;
  const date = when ? ymd(when) : '';
  const day = Math.floor(hour / 24);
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

  // 재생: 한 시간씩 앞으로, 주 끝에서 멈춤
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing || !u) return;
    const t = setInterval(() => {
      if (hour >= u.hours - 1) { setPlaying(false); return; }
      setHour(hour + 1);
    }, 220);
    return () => clearInterval(t);
  }, [playing, hour, u, setHour]);
  useEffect(() => { setPlaying(false); }, [u]);

  // 방 찾기: 방 번호(라벨) → id
  const [q, setQ] = useState('');
  const [qErr, setQErr] = useState('');
  const findRoom = (s: string) => {
    const key = s.trim().replace(/호$/, '');
    for (const f of floors) {
      const r = f.rooms.find((x) => x.label === key && !NON_METERED.includes(x.type));
      if (r) { setFloor(f.level); setRoom(r.id); setQErr(''); return; }
    }
    setQErr('방 번호를 확인해 주세요. 예: 310');
  };

  const alertSet = useMemo(() => new Set(data?.anomaly && u && alertAt(data.anomaly, u, hour) ? [data.anomaly.room_id] : []), [data?.anomaly, u, hour]);
  const weekEnd = u ? ymd(dateAt(u, u.hours - 1)) : '';
  const weekStart = u ? ymd(u.start) : '';
  const live = !!u && u.source !== '가상';
  const peak = u ? peakHour(u, day) : null;

  return (
    <div className="cmp-detail cmp-detail-rich" role="region" aria-label="IT관 3D 자세히 보기">
      <header>
        <b>IT관 3D</b><small>방별 전기 · 가상 데이터</small>
        <button className="cmp-back" onClick={onExit}>캠퍼스로 돌아가기</button>
      </header>
      {/* 보기 전환: 외관(창 색 = 그 시각 방 사용량, 밤엔 창빛) ↔ 층별 내부 */}
      <div className="cmp-d-view" role="group" aria-label="보기">
        <button className={view === 'exterior' ? 'on' : ''} aria-pressed={view === 'exterior'} onClick={() => { setView('exterior'); setFloor(null); setRoom(null); setExploded(false); }}>외관</button>
        <button className={view === 'interior' ? 'on' : ''} aria-pressed={view === 'interior'} onClick={() => { setView('interior'); if (floor === null) setExploded(true); }}>층별 내부</button>
      </div>
      {/* 보기 설정(구 3D '보기 설정'): 외관 = 앞/뒤(필로티), 내부 = 층 분해 */}
      <div className="cmp-d-opts" role="group" aria-label="보기 설정">
        {view === 'exterior'
          ? <button className={rear ? 'on' : ''} aria-pressed={rear} onClick={() => setRear(!rear)}>{rear ? '앞에서 보기' : '뒤(필로티)에서'}</button>
          : <button className={exploded ? 'on' : ''} aria-pressed={exploded} onClick={() => setExploded(!exploded)}>층 분해</button>}
      </div>
      {!u ? <p className="cmp-d-msg" role="status">방별 사용량을 불러오는 중…</p> : (
        <>
          {/* 건물 전력: 그 시각 kW + 그날 24시간 꺾은선 + 하루 합계·최대 */}
          <section className="cmp-d-kpi">
            <p className="big"><span>{when ? `${md(when)}(${DOW[(when.getDay() + 6) % 7]}) ${when.getHours()}시` : ''}{u.source === '가상' ? ' · 오프라인 예시' : ''}</span>
              <b>{fmt(buildingAt(u, hour), 0)}</b><i>kW</i></p>
            <DaySpark usage={u} day={day} hour={hour} />
            <p className="sub">하루 <b>{fmt(buildingDay(u, day), 0)} kWh</b>{peak ? <> · 최대 <b>{peak.k % 24}시 {fmt(peak.kw, 0)} kW</b></> : null}</p>
          </section>

          {/* 시간: 주 이동 · 재생 · 시간 막대(요일 눈금) */}
          <section className="cmp-d-timebar">
            <div className="wk">
              <button onClick={() => goTo(addDays(mondayOf(weekStart), -7), hour % 24)} disabled={!live || busy || weekStart <= RANGE.min} aria-label="이전 주">‹</button>
              <span>{weekStart.slice(5).replace('-', '.')} – {weekEnd.slice(5).replace('-', '.')}{busy ? ' · 불러오는 중' : ''}</span>
              <button onClick={() => goTo(addDays(mondayOf(weekStart), 7), hour % 24)} disabled={!live || busy || weekEnd >= RANGE.max} aria-label="다음 주">›</button>
              <button className="play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? '일시정지' : '재생'} title={playing ? '일시정지' : '한 시간씩 재생'}>
                <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor">
                  {playing ? <><rect x="3" y="2" width="3.5" height="12" /><rect x="9.5" y="2" width="3.5" height="12" /></> : <path d="M4 2l10 6-10 6z" />}
                </svg>
              </button>
            </div>
            <input type="range" min={0} max={u.hours - 1} value={hour} onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} aria-label="시각" />
            <div className="days" aria-hidden="true">
              {Array.from({ length: Math.ceil(u.hours / 24) }, (_, i) => (
                <button key={i} tabIndex={-1} className={i === day ? 'on' : ''} onClick={() => setHour(i * 24 + (hour % 24))}>{DOW[(dateAt(u, i * 24).getDay() + 6) % 7]}</button>
              ))}
            </div>
          </section>

          {/* 이상 후보: 누르면 그 주·그 방으로 */}
          {data!.anomalies.length > 0 && (
            <section className="cmp-d-sec">
              <h4>이상 후보 {data!.anomalies.length}건</h4>
              <div className="cmp-d-alerts">
                {data!.anomalies.map((a) => (
                  <button key={`${a.room_id}-${a.month}`} className={`cmp-d-alert${data!.anomaly === a ? ' on' : ''}`} disabled={busy} title={a.story}
                    onClick={() => { goTo(a.start, 14, a); setFloor(a.floor); setRoom(a.room_id); }}>
                    <i aria-hidden="true">◆</i><span><b>{a.title}</b><small>{a.story}</small></span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* 층별 사용량: 층 누르면 그 층만, 다시 누르면 전체 */}
          <section className="cmp-d-sec">
            <h4>층별 사용량 <small>{DOW[(dateAt(u, day * 24).getDay() + 6) % 7]}요일 kWh · 칸 = 방(그 시각)</small>
              <button className={`all${floor === null ? ' on' : ''}`} onClick={() => { setFloor(null); setRoom(null); }}>전체</button></h4>
            <LevelMap floors={floors} usage={u} day={day} hour={hour} norm={norm} alert={alertSet} sel={floor} mode={mode}
              onPick={(l) => { setFloor(floor === l ? null : l); setRoom(null); }} />
          </section>

          {/* 방 찾기 */}
          <form className="cmp-d-find" onSubmit={(e) => { e.preventDefault(); findRoom(q); }}>
            <input value={q} onChange={(e) => { setQ(e.target.value); setQErr(''); }} placeholder="방 번호 (예: 310)" aria-label="방 찾기" aria-invalid={!!qErr}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault(); }} />
            <button type="submit">찾기</button>
          </form>
          {qErr && <p className="cmp-d-note" role="alert">{qErr}</p>}

          {/* 방 상세: 그 시각 kW + 24시간 실제·평소 + 이 달 맥락 */}
          {info && (
            <div className="cmp-d-room">
              <div className="cmp-d-room-h"><b>{info.r.label} {info.r.name}</b><button onClick={() => setRoom(null)} aria-label="방 선택 해제">×</button></div>
              <small>{info.f.label} · {info.r.use} · 이 시각 {fmt(u.rooms[info.r.id]?.[hour] ?? 0, 2)} kW</small>
              {detail ? <RoomDetail d={detail} hour={hour % 24} note={data!.anomaly?.room_id === info.r.id ? data!.anomaly.story : undefined} />
                : <p className="cmp-d-note">{err ? '방 상세를 불러오지 못했습니다' : u.source === '가상' ? '오프라인 예시라 방 상세가 없어요' : '방 상세를 불러오는 중…'}</p>}
            </div>
          )}

          {/* 색 범례: 방별 kW (0 ~ 상위 2%) */}
          <div className="cmp-d-legend">
            <i style={{ background: heatGradient(mode) }} />
            <div>{[0, 0.5, 1].map((t) => <span key={t}>{fmt(norm * t, norm < 10 ? 1 : 0)}{t === 1 ? '+' : ''}</span>)}</div>
            <small>방별 전력(kW) · <em>◆ 이상 후보</em>{data!.anomaly ? ` (${data!.anomaly.title})` : ''}</small>
          </div>
        </>
      )}
    </div>
  );
}
