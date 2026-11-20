# Tasks: widget-ui

상태 기준 (2026-11-20)
- `[x]` 코드에 구현됨. **실제 배포 화면에서는 아직 확인 못 함** (이 Mac에 Node가 없어 빌드 못 함, CloudFront는 임시 페이지).
  작성자(PR #3)는 로컬에서 실제 AI로 화면 E2E(콘솔 오류 0)를 했다고 기록.
- 백엔드 API는 2026-11-20 12:39 배포본에서 과제 1~6 질문 모두 200 확인 (B).
- `[ ]` 아직 안 함

## 1. 구현된 것 (PR #3)
- [x] 1.1 프로젝트 뼈대: Next.js 정적 export, TypeScript, Chart.js, 어두운 테마
  - _Requirements: 9.1_
- [x] 1.2 API 클라이언트 6개 함수 + 에러 → 토스트 + `x-api-key` + mock 모드
  - _Requirements: 8.1–8.4_
- [x] 1.3 질문 입력, 답변 블록 쌓기, 대기 단계 문구, 후속 질문 칩, 대화 6개 전송
  - _Requirements: 1.1–1.5_
- [x] 1.4 위젯 5종 (kpi, bar, line, table, campus_map), size·order 배치, 여러 series, highlight 음영, note
  - _Requirements: 2.1–2.8_
- [x] 1.5 접속·사용자 변경 시 자동 브리핑, 캠퍼스 지도 핀 색·클릭 질문
  - _Requirements: 3.1–3.4_
- [x] 1.6 대시보드 저장·목록·열기(질문 재실행)·삭제, 고정 제안, 사용자 u1~u3
  - _Requirements: 5.1–5.6_
- [x] 1.7 상단 메타(기준일·site·건물·미터), 오른쪽 데이터 통합 현황
  - _Requirements: 6.1, 6.2_
- [x] 1.8 "AI가 한 일" trace (단계·도구·ms·SQL 코드 블록)
  - _Requirements: 7.1, 7.2_
- [x] 1.9 반응형 (1000px 이하 1열)
  - _Requirements: 9.2_

## 2. 백엔드와 이름 맞추기 (A 담당, 작은 수정)
- [x] 2.1 `AnswerBlock.tsx`의 `INTENT_LABEL`을 백엔드 intent에 맞추기
  - 추가: trend=추이, compare_period=기간 비교, anomalies=이상 징후, explain=원인 분석, clusters=패턴 분류, campus=캠퍼스 지도, overview=데이터 현황, chat=안내
  - 정리: timeseries·anomaly·compare·clarify (백엔드에 없음)
  - _Requirements: 1.6_
- [x] 2.2 `page.tsx`의 `DQ_LABEL`에 missing_raw=원본 결측, outliers_spike=급등값 표시, outliers_zero_run=연속 0 구간 표시 추가 (outliers_flagged는 백엔드에 없음)
  - _Requirements: 6.2_
- [x] 2.3 `types.ts`의 `Dashboard.createdAt`을 `number`로 (백엔드는 epoch 초)
- [x] 2.4 `mock/data.ts`의 intent 값(`anomaly`)을 백엔드 이름(`explain`)으로, mock `createdAt`도 숫자로 (2.3과 함께, `api.ts`의 mock 저장 값도)
- 참고: 입력창 예시 "Luke관"은 실제 BDG2 Bull 건물이라 고칠 필요 없음 (B 확인)

## 3. 빌드·배포 (B)
- [x] 3.1 이 Mac에 Node + pnpm 설치 (Node 26, pnpm 12)
- [x] 3.2 `cd frontend && pnpm install && pnpm build` 로컬 빌드 성공, 타입 오류 0
- [x] 3.3 `./infra/deploy_frontend.sh` → CloudFront 주소에서 화면 열림
  - _Requirements: 9.1_
- [x] 3.4 배포 화면에서 확인 (2026-11-20 13:0x, 지도 핀 클릭은 미확인): 브리핑 → 질문 3개 → 지도 핀 클릭 → 저장 → 새로고침 후 열기 → 삭제, 브라우저 콘솔 오류 0
  - _Requirements: 1–7_
- [x] 3.5 사용자 u1 대시보드 목록 500 해결 (옛 형식 테스트 항목 2개 삭제 — B, 삭제 확인 필요)
  - _Requirements: 5.2_

## 4. 데모 품질 (H+18 전)
- [ ] 4.1 1920×1080에서 데모 질문별 위젯 배치 확인, 넘치면 size 조정 요청(백엔드 layout)
  - _Requirements: 9.3_
- [x] 4.2 대시보드 열기: 저장 질문을 병렬로 보내고 도착하는 대로 저장 순서에 맞춰 표시 (history 없이 독립 실행). 빌드만 확인, 실제 화면 미확인
- [x] 4.3 지도 핀이 가상 배치라는 안내 문구 (백엔드 note에 "가상"이 없으면 프론트가 기본 문구 표시). 빌드만 확인
  - _Requirements: 3.5_
- [ ] 4.4 데모 녹화 시 "AI가 한 일"을 펼쳐 SQL·시간이 보이게 (발표 시나리오와 맞추기)

## 범위에서 뺀 것 (2026-11-20)
- 부산대 정문 상권 지도·업종·유동인구 화면 (2층) — 코드 제거됨 (`chore/remove-busan`)
- 층 평면도 `floorplan` 위젯, 가상 IDU 상태, 제어 시뮬레이션 화면 (과제 4 사이드)
