# Tasks: digital-twin

순서: **0 공통 → (C 데이터 ∥ D 계약·에이전트 ∥ A mock 화면) → B 연결·배포 → 통합 확인**
1차 = 3D + 층·방 선택 + 방 상세. 2차 = 시간 재생, 제어 시뮬레이션. H+18 전에 1차까지 끝내는 것이 목표.

## 0. 공통 (먼저, 30분)
- [ ] 0.1 D1(날짜 맞추기), D2(도면 범위) 결정 — 기본값은 requirements.md
- [ ] 0.2 `product.md` 범위에 "IT관 가상 디지털 트윈" 반영 확인 (이 브랜치에서 추가함)
- [ ] 0.3 `api-contract.md`의 `/twin`, `/twin/room`, `floorplan` 계약 확정 (이 브랜치에 초안). 바꾸면 팀 공유
- [ ] 0.4 시간표·도면 원본을 C에게 전달 (개인 정보 제거)

## C. 데이터 (`data_prep/`, `backend/tools/twin.py`)
- [ ] C1 층별 도면 → `twin_floors.json` + `twin_rooms` (방 도형·용도·면적·IDU 번호). 1차는 대표 층 2~3개 자세히, 나머지는 외곽선
  - _Requirements: 6.1_
- [ ] C2 시간표 → `twin_schedule` (방·요일·시각, D1 날짜에 맞춤)
  - _Requirements: 6.2_
- [ ] C3 `build_twin.py`: 대체 건물 실제 사용량을 방별로 배분 → `twin_room_hourly` (합계 일치 검사 포함), 이상 시나리오 1~2개
  - 출발점: `role/c-data` 브랜치의 `build_virtual.py` (c8267bb)
  - _Requirements: 6.3, 6.4_
- [ ] C4 `export_athena.py`로 `data/athena/twin_*/` + `infra/athena/twin_*.sql` 생성 → 압축해서 B에게 (git에는 데이터 파일 올리지 않음)
  - _Requirements: 6.5_
- [ ] C5 `backend/tools/twin.py`: `twin_day`, `room_detail`, `twin_anomalies` (level 계산 규칙 포함), 로컬 DuckDB로 테스트
  - _Requirements: 3.1–3.4, 3.6, 4.3_
- [ ] C6 `data-schema.md`에 트윈 테이블 추가

## D. 에이전트 (`backend/agent.py`, `db.py`, `prompts/`)
- [ ] D1 `api-contract.md` 계약 확정 주도 (0.3), A·C와 열 이름 맞추기
- [ ] D2 intent `twin` 추가: "IT관 3층 어디가 이상해?", "303호 왜 켜져 있어?" → `twin_anomalies` / `room_detail` → `floorplan` 위젯 + 근거 숫자 문장
  - _Requirements: 5.1, 5.2_
- [ ] D3 `db.py` 스키마 설명에 twin 테이블 추가 (자유 SQL용)
- [ ] D4 테스트: 트윈 질문 3개 규칙 모드 회귀 시험 추가
- [ ] D5 (2차) 제어 시뮬레이션: "이 방 냉방 끄면 얼마 아껴?" → 예상 절감 kWh
  - _Requirements: 5.3_

## A. 화면 (`frontend/`)
- [ ] A1 three.js + @react-three/fiber + @react-three/drei 추가, 계약 형식의 mock(`/twin`, `/twin/room`)으로 먼저 개발
- [ ] A2 3D 건물: 층 쌓기, 방 바닥 판 `level` 색, 회전·확대, "가상 데이터 · 가상 학기" 배지
  - _Requirements: 1.1–1.4_
- [ ] A3 층 클릭 → 그 층 평면도 보기, 방 hover 정보
  - _Requirements: 2.1, 2.3_
- [ ] A4 방 클릭 → 상세 패널: KPI 3개, 24시간 선 차트(실제·평소·수업 음영), IDU 표, "이 방 왜 그래?" → `/ask`
  - _Requirements: 2.2, 3.1–3.5_
- [ ] A5 `floorplan` 위젯을 답변 카드에서 그리기 (2D SVG, 에이전트 답변용)
  - _Requirements: 5.1_
- [ ] A6 WebGL 없을 때 2D 대체 화면
  - _Requirements: 1.5_
- [ ] A7 (2차) 시간 슬라이더 + 재생
  - _Requirements: 4.1–4.3_
- [ ] A8 화면 용량 확인 (3D 추가분 1MB 이내)
  - _Requirements: 7.2_

## B. 인프라·연결 (`infra/`, `backend/handler.py`)
- [ ] B1 `handler.py`에 `GET /twin`, `GET /twin/room` 경로 (C5 함수 호출, 잘못된 날짜·방 400/404)
  - _Requirements: 7.3_
- [ ] B2 C 데이터 받으면 열 검사 → `06_data_tables.sh`로 업로드, 행 수·합계 일치 확인
  - _Requirements: 6.5_
- [ ] B3 배포 후 성능: `/twin` 응답 크기·시간, `/twin/room` 2초 이내. 느리면 `twin_room_hourly` 날짜 파티션 제안
  - _Requirements: 3.6_
- [ ] B4 Lambda 패키지 크기 확인 (현재 약 201MB / 한도 250MB), 프론트 재배포
  - _Requirements: 7.1_
- [ ] B5 `infra-deploy` spec에 트윈 반영, 데모 질문·클릭 흐름 검증 기록

## 통합 확인 (데모 시나리오)
- [ ] T1 트윈 화면 열기 → 3층에 빨간 방(303) 보임
- [ ] T2 303 클릭 → 수업 없는 주말에 사용량 튐, 수업 외 사용량 숫자
- [ ] T3 "이 방 왜 그래?" → 에이전트가 근거 숫자와 함께 원인 후보 설명 + `floorplan` 위젯
- [ ] T4 (2차) 슬라이더로 하루 재생, "냉방 끄면 얼마 아껴?" → 절감 kWh
