'use client';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import './itgwan.css';
import type { Floor, FloorsFile, Usage } from './data';
import { NON_METERED, loadFloors, loadRoomUsage } from './data';
import {
  DOW, buildingAt, buildingDay, dateAt, dayOf, dayTotal, findAnomalies, floorDay, hourOf, indexRooms,
  activeAlertRooms, fromServer, maxRoomKw, peakHour, topRoom, vsType, vsUsual, type Anomaly,
} from './analysis';
import { C, heatColor } from './tokens';
import type { SceneProps } from './Building3D';

const Building3D = dynamic(() => import('./Building3D'), { ssr: false, loading: () => <div className="itg-loading">3D 불러오는 중…</div> });

type Focus = SceneProps['focus'];
// 발표 연출의 주인공 방. 팀 데이터(B 배포)에서는 이상 시나리오 방으로 바꾼다 (기본 903 = 브라우저 가상 데이터의 시나리오)
const FOCUS_ROOM = process.env.NEXT_PUBLIC_ITGWAN_FOCUS_ROOM || '903';
const fmt = (v: number, d = 0) => v.toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });

export default function ItgwanApp() {
  const [file, setFile] = useState<FloorsFile | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [err, setErr] = useState('');
  const [hour, setHour] = useState(3 * 24 + 14); // 목요일 14시로 시작(재생하면 밤에 903만 남는 게 보인다)
  const [playing, setPlaying] = useState(false);
  const [exploded, setExploded] = useState(false);
  const [shadows, setShadows] = useState(false);
  const [bloom, setBloom] = useState(true);
  const [selFloor, setSelFloor] = useState<number | null>(null);
  const [selRoom, setSelRoom] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus>({ kind: 'ext', view: 'front' });
  const [mode, setMode] = useState<'exterior' | 'interior'>('exterior'); // 첫 화면 = 외관
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState('');

  useEffect(() => {
    loadFloors().then(async (f) => { setFile(f); setUsage(await loadRoomUsage(f.floors)); }).catch((e) => setErr(String(e)));
  }, []);
  // 재생(타임랩스): 하루 ≈ 20초(1시간 ≈ 0.83초) — 하늘·창빛이 함께 바뀐다
  useEffect(() => {
    if (!playing || !usage) return;
    const t = setInterval(() => setHour((h) => (h + 1) % usage.hours), 833);
    return () => clearInterval(t);
  }, [playing, usage]);

  // 발표 오프닝 자동 연출(약 25초): 낮 3/4 외관 → 해 지며 창빛 → 새벽 3시 903만 → 903으로 줌 → 내부 분해·903 패널
  const [directing, setDirecting] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopDirect = () => { timers.current.forEach(clearTimeout); timers.current = []; setDirecting(false); };
  const startDirect = () => {
    stopDirect();
    setDirecting(true); setPlaying(false);
    setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null);
    setFocus({ kind: 'ext', view: 'front' }); setHour(3 * 24 + 14); // 목 14시
    const at = (ms: number, f: () => void) => timers.current.push(setTimeout(f, ms));
    for (let i = 1; i <= 13; i++) at(900 * i, () => setHour(3 * 24 + 14 + i)); // → 금 03시
    at(15000, () => setFocus({ kind: 'ext', view: 'zoom', room: FOCUS_ROOM }));
    const focusFloor = file?.floors.find((f) => f.rooms.some((r) => r.id === FOCUS_ROOM))?.level ?? 9;
    at(19500, () => { setMode('interior'); setExploded(true); setSelRoom(FOCUS_ROOM); setSelFloor(focusFloor); setFocus({ kind: 'room', id: FOCUS_ROOM }); });
    at(25000, () => setDirecting(false));
  };
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const floors = file?.floors ?? [];
  const idx = useMemo(() => indexRooms(floors), [floors]);
  const anomalies = useMemo(() => (usage ? [...fromServer(floors, usage), ...findAnomalies(floors, usage)] : []), [floors, usage]);
  const alertRooms = useMemo(() => new Set(anomalies.flatMap((a) => a.rooms)), [anomalies]);
  const activeAlerts = useMemo(() => activeAlertRooms(anomalies, hour), [anomalies, hour]);
  const norm = useMemo(() => (usage ? maxRoomKw(usage) : 1), [usage]);

  if (err) return <div className="itg-root"><div className="itg-loading">불러오기 실패: {err}</div></div>;
  if (!file || !usage) return <div className="itg-root"><div className="itg-loading">IT관 데이터 불러오는 중…</div></div>;

  const day = dayOf(usage, hour);
  const now = dateAt(usage, hour);
  const nowKw = buildingAt(usage, hour);
  const todayKwh = buildingDay(usage, day);
  const peak = peakHour(usage, day);

  // 방·층을 고르면 내부 보기로(외피 페이드 → 층 분해 → 방 히트맵)
  const pickRoom = (id: string) => {
    const info = idx.get(id);
    if (!info) return;
    setMode('interior'); setExploded(true);
    setSelRoom(id); setSelFloor(info.floor); setFocus({ kind: 'room', id });
  };
  const pickFloor = (level: number | null) => {
    setMode('interior'); if (level === null) setExploded(true);
    setSelRoom(null); setSelFloor(level); setFocus(level === null ? { kind: 'building' } : { kind: 'floor', level });
  };
  const exterior = (view: 'front' | 'rear' | 'corner') => {
    setMode('exterior'); setExploded(false); setSelRoom(null); setSelFloor(null); setFocus({ kind: 'ext', view });
  };
  const goAnomaly = (a: Anomaly) => { setHour(a.hour); pickRoom(a.rooms[0]); };

  // ---- 질문: 백엔드 없이 로컬 규칙으로 해석(나중에 /ask 응답의 floor·room으로 같은 동작을 부르면 된다) ----
  const ask = (text: string) => {
    const s = text.trim();
    if (!s) return;
    const room = s.match(/(\d{3,4}(?:-\d)?)\s*호?/);
    const fl = s.match(/(지하\s*1|B1|\d{1,2})\s*층/i);
    if (/가장|제일|최대|top|많이 쓰/i.test(s) && !room) {
      const t = topRoom(floors, usage, day);
      const info = idx.get(t.id)!;
      pickRoom(t.id);
      setAnswer(`${DOW[day]}요일 가장 많이 쓴 방은 ${info.label} ${info.room.label} ${info.room.name} — 하루 ${fmt(t.kwh)} kWh (건물 전체의 ${fmt((t.kwh / todayKwh) * 100, 1)}%)`);
    } else if (/주말/.test(s)) {
      const a = anomalies.find((x) => x.kind === 'weekend');
      if (a) { goAnomaly(a); setAnswer(`주말 이상: ${a.title}. ${a.detail}`); } else setAnswer('이번 주 주말에는 같은 유형 대비 튀는 방이 없어요.');
    } else if (/야간|밤|새벽|심야/.test(s)) {
      const a = anomalies.find((x) => x.kind === 'night');
      if (a) { goAnomaly(a); setAnswer(`야간 이상: ${a.title}. ${a.detail}`); } else setAnswer('야간에 튀는 방이 없어요.');
    } else if (room && [...idx.values()].some((x) => x.room.label === room[1])) {
      const id = [...idx.values()].find((x) => x.room.label === room[1])!.room.id;
      const info = idx.get(id)!;
      const v = vsUsual(usage, id, day);
      pickRoom(id);
      const vt = vsType(floors, usage, id, day);
      setAnswer(`${info.label} ${info.room.label} ${info.room.name}: ${DOW[day]}요일 ${fmt(v.today, 1)} kWh — 같은 유형(${vt?.type}) 면적당 중앙값 대비 ${vt && vt.pct >= 0 ? '+' : ''}${fmt(vt?.pct ?? 0)}%`);
    } else if (fl) {
      const level = /지하|B1/i.test(fl[1]) ? 0 : Number(fl[1]);
      const f = floors.find((x) => x.level === level);
      if (f) {
        pickFloor(level);
        const rooms = f.rooms.filter((r) => usage.rooms[r.id]);
        const top = rooms.map((r) => ({ r, v: dayTotal(usage, r.id, day) })).sort((a, b) => b.v - a.v)[0];
        const a = anomalies.find((x) => x.floor === level);
        setAnswer(`${f.label} ${DOW[day]}요일 ${fmt(floorDay(usage, f, day))} kWh, 가장 많이 쓴 방 ${top?.r.label} ${top?.r.name}(${fmt(top?.v ?? 0)} kWh)` + (a ? ` · 이상: ${a.title}` : ''));
      }
    } else if (/이상|문제|낭비/.test(s)) {
      if (anomalies[0]) goAnomaly(anomalies[0]);
      setAnswer(anomalies.length ? `이상 ${anomalies.length}건: ` + anomalies.map((a) => a.title).join(' / ') : '이상 징후가 없어요.');
    } else {
      setAnswer(`예: "9층", "${FOCUS_ROOM}", "주말", "야간", "가장 많이 쓰는 방"`);
    }
    // TODO(백엔드 연결): POST /ask {question} → 응답의 대상 층·방으로 pickFloor/pickRoom 호출
  };

  const labels = anomalies.map((a) => ({ room: a.rooms[0], text: a.title }));
  if (selRoom && !alertRooms.has(selRoom)) {
    const info = idx.get(selRoom)!;
    labels.push({ room: selRoom, text: `${info.room.label} ${info.room.name} · ${fmt(usage.rooms[selRoom]?.[hour] ?? 0, 1)} kW` });
  }

  const sel = selRoom ? idx.get(selRoom) : null;
  const selV = selRoom ? vsUsual(usage, selRoom, day) : null;
  const selDay = selRoom ? (usage.rooms[selRoom] || []).slice(day * 24, day * 24 + 24) : [];
  const selMax = Math.max(1e-6, ...selDay);
  const selT = selRoom ? vsType(floors, usage, selRoom, day) : null;

  return (
    <div className="itg-root">
      <div className="itg-canvas">
        <Building3D floors={floors} usage={usage} hour={hour} norm={norm} exploded={exploded} shadows={shadows} bloom={bloom}
          selectedFloor={selFloor} selectedRoom={selRoom} alertRooms={alertRooms} labels={labels} focus={focus} onPickRoom={pickRoom} mode={mode} activeAlerts={activeAlerts} />
      </div>

      <header className="itg-top">
        <div className="itg-brand">
          <b>부산대학교 IT관</b>
          <span>102동 · 지하1층·지상10층 · 13,161㎡ · 학교 최초 BEMS</span>
        </div>
        <div className="itg-top-r">
          <span className="itg-badge">{usage.source === '가상' ? '가상 데이터' : '가상 데이터 · 팀 생성'}</span>
          <a className="itg-link" href="../">캠퍼스 대시보드 →</a>
        </div>
      </header>

      <aside className="itg-left">
        <section className="itg-card">
          <h3>{now.getMonth() + 1}월 {now.getDate()}일 ({DOW[day]}) {String(hourOf(hour)).padStart(2, '0')}:00</h3>
          <div className="itg-kpi"><span>지금 건물 전체</span><b>{fmt(nowKw)}<i>kW</i></b></div>
          <div className="itg-kpi2">
            <div><span>오늘 누적</span><b>{fmt(todayKwh)}<i>kWh</i></b></div>
            <div><span>피크</span><b>{String(hourOf(peak.k)).padStart(2, '0')}시<i>{fmt(peak.kw)} kW</i></b></div>
          </div>
        </section>
        <section className="itg-card">
          <h3>이상 {anomalies.length}건 <small>자기 평소·같은 유형 방 대비</small></h3>
          {anomalies.map((a) => (
            <button key={a.key} className="itg-alert" onClick={() => goAnomaly(a)}>
              <i className="dot" />
              <span><b>{idx.get(a.rooms[0])?.label} {a.title}</b><small>{a.detail}</small></span>
            </button>
          ))}
        </section>
        <section className="itg-card">
          <h3>층별 한눈에 <small>{DOW[day]}요일 kWh</small></h3>
          <LevelMap floors={floors} usage={usage} day={day} hour={hour} norm={norm} alert={alertRooms} sel={selFloor} onPick={pickFloor} />
        </section>
      </aside>

      <nav className="itg-floors" aria-label="층 선택">
        <button className={selFloor === null ? 'on' : ''} onClick={() => pickFloor(null)}>전체</button>
        {[...floors].reverse().map((f) => (
          <button key={f.level} className={selFloor === f.level ? 'on' : ''} onClick={() => pickFloor(f.level)}>
            {f.label}{anomalies.some((a) => a.floor === f.level) && <i className="dot" />}
          </button>
        ))}
      </nav>

      {sel && selV && (
        <aside className="itg-room">
          <div className="itg-room-h">
            <span>{sel.label} · {sel.room.type}</span>
            <button aria-label="닫기" onClick={() => { setSelRoom(null); setFocus(selFloor === null ? { kind: 'building' } : { kind: 'floor', level: selFloor }); }}>×</button>
          </div>
          <h2>{sel.room.label} {sel.room.name}</h2>
          {alertRooms.has(selRoom!) && <p className="itg-warn">{anomalies.find((a) => a.rooms.includes(selRoom!))?.detail}</p>}
          <div className="itg-kpi2">
            <div><span>지금</span><b>{fmt(usage.rooms[selRoom!]?.[hour] ?? 0, 1)}<i>kW</i></b></div>
            <div><span>{DOW[day]}요일 합계</span><b>{fmt(selV.today, 1)}<i>kWh</i></b></div>
          </div>
          {selT && <div className="itg-vs">같은 유형({selT.type} {selT.n}곳) 면적당 중앙값 대비 <b className={selT.pct > 50 ? 'up' : ''}>{selT.pct >= 0 ? '+' : ''}{fmt(selT.pct)}%</b></div>}
          {!alertRooms.has(selRoom!) && <div className="itg-vs">평소 같은 요일 대비 <b className={selV.pct > 20 ? 'up' : ''}>{selV.pct >= 0 ? '+' : ''}{fmt(selV.pct)}%</b> <small>(평소 {fmt(selV.usual, 1)} kWh)</small></div>}
          <svg className="itg-bars" viewBox="0 0 240 70" role="img" aria-label="24시간 사용량">
            {selDay.map((v, h) => (
              <rect key={h} x={h * 10} y={66 - (v / selMax) * 60} width={8} height={Math.max(1, (v / selMax) * 60)}
                fill={h === hourOf(hour) ? C.accent : heatColor(v / norm)} />
            ))}
          </svg>
          <div className="itg-bars-x"><span>0시</span><span>6</span><span>12</span><span>18</span><span>23시</span></div>
          <small className="itg-area">면적 약 {fmt(sel.room.w * sel.room.h * 0.49)}㎡ (건물 길이 70 m 가정 환산)</small>
        </aside>
      )}

      <footer className="itg-bottom">
        <div className="itg-time">
          <button className="itg-play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? '일시정지' : '재생'}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="currentColor">
              {playing ? <><rect x="3" y="2" width="3.5" height="12" /><rect x="9.5" y="2" width="3.5" height="12" /></> : <path d="M4 2l10 6-10 6z" />}
            </svg>
          </button>
          <div className="itg-track">
            <input type="range" min={0} max={usage.hours - 1} value={hour} onChange={(e) => { setPlaying(false); setHour(Number(e.target.value)); }} aria-label="시각" />
            <div className="itg-ticks">
              {Array.from({ length: Math.floor(usage.hours / 24) }, (_, d) => (
                <span key={d} style={{ left: `${(d * 24 / usage.hours) * 100}%` }} className={d >= 5 ? 'we' : ''}>{DOW[d]}</span>
              ))}
              {anomalies.map((a) => (
                <i key={a.key} className="tick" style={{ left: `${(a.hour / usage.hours) * 100}%` }} title={a.title} />
              ))}
            </div>
          </div>
          <div className="itg-toggles">
            <button className={`itg-direct ${directing ? 'on' : ''}`} onClick={() => (directing ? stopDirect() : startDirect())}>
              {directing ? '연출 정지' : '자동 연출'}
            </button>
            <span className="itg-seg" role="group" aria-label="보기">
              <button className={mode === 'exterior' && (focus as { view?: string }).view === 'front' ? 'on' : ''} onClick={() => exterior('front')}>외관 정면</button>
              <button className={mode === 'exterior' && (focus as { view?: string }).view === 'rear' ? 'on' : ''} onClick={() => exterior('rear')}>뒤(필로티)</button>
              <button className={mode === 'interior' ? 'on' : ''} onClick={() => pickFloor(null)}>내부 보기</button>
            </span>
            {mode === 'interior' && <button className={exploded ? 'on' : ''} onClick={() => setExploded((v) => !v)}>층 분해</button>}
            <button className={bloom ? 'on' : ''} onClick={() => setBloom((v) => !v)}>발광</button>
            <button className={shadows ? 'on' : ''} onClick={() => setShadows((v) => !v)}>그림자</button>
          </div>
        </div>
        <form className="itg-ask" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`IT관에 물어보세요 — "9층", "${FOCUS_ROOM}", "주말", "가장 많이 쓰는 방"`} aria-label="질문" />
          <button type="submit">묻기</button>
        </form>
        {answer && <p className="itg-answer">{answer}</p>}
      </footer>

      <div className="itg-legend">
        <span>낮음</span><i style={{ background: `linear-gradient(90deg, ${heatColor(0)}, ${heatColor(0.5)}, ${heatColor(1)})` }} /><span>높음</span>
        <i className="sw" style={{ background: C.alert }} /><span>이상</span>
      </div>
    </div>
  );
}

function LevelMap({ floors, usage, day, hour, norm, alert, sel, onPick }: {
  floors: Floor[]; usage: Usage; day: number; hour: number; norm: number; alert: Set<string>; sel: number | null; onPick: (l: number) => void;
}) {
  const totals = floors.map((f) => floorDay(usage, f, day));
  const max = Math.max(1, ...totals);
  return (
    <div className="itg-levels">
      {[...floors].reverse().map((f) => {
        const i = floors.indexOf(f);
        const rooms = f.rooms.filter((r) => !NON_METERED.includes(r.type) && r.type !== 'EV' && r.type !== '화장실');
        return (
          <button key={f.level} className={`row ${sel === f.level ? 'on' : ''}`} onClick={() => onPick(f.level)}>
            <span className="lv">{f.label}</span>
            <span className="cells">
              {rooms.slice(0, 22).map((r) => (
                <i key={r.id} style={{ background: alert.has(r.id) ? C.alert : heatColor((usage.rooms[r.id]?.[hour] ?? 0) / norm) }} title={`${r.label} ${r.name}`} />
              ))}
            </span>
            <span className="bar"><i style={{ width: `${(totals[i] / max) * 100}%` }} /></span>
            <span className="num">{Math.round(totals[i]).toLocaleString()}</span>
          </button>
        );
      })}
    </div>
  );
}
