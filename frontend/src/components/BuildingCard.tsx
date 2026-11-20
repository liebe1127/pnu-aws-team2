'use client';
// 캠퍼스 지도에서 건물을 누르면 지도 옆에 바로 뜨는 간략 카드. LLM 호출 없음(/meta·브리핑 campus_map 행만 씀).
// 모든 건물에 [원인 조사]·[3D 모델] 버튼이 있다. 3D는 도면이 있는 건물(지금 IT관)만 열리고 나머지는 '도면 준비 중'.
import { fmt } from '@/components/Widget';
import { pctColor } from '@/lib/campus-status';
import { MODEL_3D, has3D } from '@/lib/campus';
import type { BuildingMeta } from '@/lib/types';

export interface CardBuilding {
  code: string; // 지도 번호. 번호 없는 건물은 ''
  name: string;
}

export default function BuildingCard({ b, info, row, hasData, busy, onInvestigate, onOpen3D, onClose }: {
  b: CardBuilding;
  /** /meta buildings 행 (용도·연면적·패턴 묶음). 사용량 데이터가 없는 건물은 없음 */
  info?: BuildingMeta;
  /** 브리핑 campus_map 행 (예상 대비 %, 주의 여부) */
  row?: Record<string, unknown>;
  hasData: boolean;
  busy: boolean;
  onInvestigate: () => void;
  onOpen3D: () => void;
  onClose: () => void;
}) {
  const pct = typeof row?.value === 'number' ? (row.value as number) : null;
  const warn = row?.level === 'warn' || row?.level === 'alert';
  const model = has3D(b.code);
  return (
    <section className="bcard" aria-label={`${b.name} 간략 정보`}>
      <header>
        {b.code && <span className="bcard-code num">{b.code}</span>}
        <h2>{b.name}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="건물 카드 닫기">×</button>
      </header>
      {info ? (
        <p className="bcard-meta">
          {[info.use, info.sqm ? `${fmt(info.sqm)} m²` : '', info.cluster].filter(Boolean).join(' · ')}
        </p>
      ) : (
        <p className="bcard-meta muted">사용량 데이터 없음</p>
      )}
      {hasData && (
        <p className="bcard-status">
          <i style={{ background: pct !== null ? pctColor(pct) : 'var(--line)' }} aria-hidden />
          {pct !== null ? <>예상 대비 <b className="num">{pct > 0 ? '+' : ''}{pct.toFixed(1)}%</b></> : '예상 대비 —'}
          {warn && <span className="bcard-warn">주의</span>}
        </p>
      )}
      <div className="bcard-actions">
        <button className="btn primary small" onClick={onInvestigate} disabled={!hasData || busy}
          title={hasData ? '이 건물의 원인을 AI로 조사' : '사용량 데이터가 없는 건물'}>
          {busy ? '분석 중…' : '원인 조사'}
        </button>
        <button className="btn outline small" onClick={onOpen3D} disabled={!model}
          title={model ? MODEL_3D[b.code] : '이 건물은 도면이 없어 3D 모델을 준비 중입니다'}>
          3D 모델
        </button>
      </div>
      {!model && <p className="bcard-note muted">3D 모델: 도면 준비 중 (지금은 IT관만)</p>}
    </section>
  );
}
