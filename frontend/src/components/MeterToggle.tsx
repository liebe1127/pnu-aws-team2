'use client';
// 미터 체크박스(전기·가스). /meta 의 meters_info 기준. 최소 1개는 항상 선택. 고르면 주소·저장값에 남고 'meterchange'.
import { useEffect, useState } from 'react';
import type { MetaResponse } from '@/lib/types';
import { readMeters, writeMeters } from '@/lib/meters';

type Info = NonNullable<MetaResponse['meters_info']>[number];

export function useSelectedMeters(info: Info[]): string[] {
  const primary = info.find((m) => m.primary)?.key ?? info[0]?.key ?? 'electricity';
  const valid = (list: string[]) => {
    const keys = new Set(info.map((m) => m.key));
    const v = list.filter((k) => keys.has(k));
    return v.length ? v : [primary];
  };
  const [sel, setSel] = useState<string[]>([primary]);
  useEffect(() => {
    if (!info.length) return;
    setSel(valid(readMeters()));
    const on = () => setSel(valid(readMeters()));
    window.addEventListener('meterchange', on);
    return () => window.removeEventListener('meterchange', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.map((m) => m.key).join(',')]);
  return sel;
}

export default function MeterToggle({ info }: { info: Info[] }) {
  const sel = useSelectedMeters(info);
  if (info.length < 2) return null; // 미터가 하나면 고를 것이 없다
  const toggle = (key: string) => {
    const next = sel.includes(key) ? sel.filter((k) => k !== key) : [...sel, key];
    if (!next.length) return; // 최소 1개
    writeMeters(info.map((m) => m.key).filter((k) => next.includes(k))); // 순서 = /meta 순서(기준 미터 먼저)
  };
  const ref = info.filter((m) => sel.includes(m.key) && m.reliability === 'reference');
  return (
    <div className="meter-toggle" role="group" aria-label="볼 미터 선택">
      {info.map((m) => {
        const on = sel.includes(m.key);
        return (
          <label key={m.key} className={`meter-chip ${on ? 'on' : ''} ${m.reliability === 'reference' ? 'ref' : ''}`}
            title={m.reliability === 'reference' ? `${m.label}: 예상 모델 신뢰 낮음(참고용)` : `${m.label} (기준 미터)`}>
            <input type="checkbox" checked={on} disabled={on && sel.length === 1} onChange={() => toggle(m.key)}
              aria-describedby={m.reliability === 'reference' && on ? 'meter-caveat' : undefined} />
            <span>{m.label}</span>
          </label>
        );
      })}
      {ref.length > 0 && (
        <span id="meter-caveat" className="hud-badge warn" role="note">
          {ref.map((m) => m.label).join('·')} 예상 모델은 계절 변화(난방 시작·종료)를 잘 못 맞춰 참고용
        </span>
      )}
    </div>
  );
}
