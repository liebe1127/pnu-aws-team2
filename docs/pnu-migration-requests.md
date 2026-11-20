# 부산대 장전캠퍼스 전환 요청 (2026-11-20, A → B·C·D)

프론트(A)는 BDG2 대신 부산대 장전캠퍼스 데이터를 쓰도록 mock·화면을 바꿨다. 실제 백엔드·데이터가 같은 형식으로 응답하면 바로 붙는다.
형식 기준: `.kiro/steering/api-contract.md` (v3), `.kiro/steering/data-schema.md` (부산대 절). **이 두 문서를 바꿨으니 팀에서 확인해 주세요.**

## C (데이터: `data_prep/`, `backend/tools/analytics.py`)
- [ ] `pnu_건물별 데이터_20261120/data/athena/*` 를 `data/` 쪽으로 가져와 `pnu_buildings`, `pnu_monthly`, `pnu_daily`, `pnu_hourly` 로 쓰기 (IT관 방 데이터는 보류)
- [ ] 건물×월 "기대 사용량"과 주의 판정 제공. 프론트 mock 기준은 앞뒤 달 평균 대비 ≥ 1.4배 (405 5월, 515 6월, 420 8월). 기준을 바꾸면 알려 주세요.
- [ ] `building_code` 는 문자열 (`410-1`, `703-1` 포함)

## D (에이전트: `backend/agent.py`, `backend/tools/query.py`)
- [ ] 쿼리·프롬프트에서 meter, site, `building_id`(Bull_education_…) 제거, `building_code` 로 건물 식별
- [ ] "지난주" 대신 월 단위 기간("최근 달", "5월") 해석. 기준일 = 2026-10-31
- [ ] 브리핑 `bar` 행 형식: `{label, code, month, excess_kwh}` (api-contract 참고)
- [ ] 원인 조사(explain) 응답의 trace `input` 에 `building=<building_code>` 를 넣기 (근거 패널이 대상 표시에 사용)

## B (인프라: `backend/handler.py`, `infra/`)
- [ ] `/meta` 응답을 새 형식으로: `campus`, `buildings[{building_code, name, use, sqm, floors_above, floors_below}]`, `meters:["electricity"]`, `sites` 제거
- [ ] `/briefing`, `/ask` 가 `site` 파라미터 없이 동작
- [ ] Athena 테이블 `infra/athena/pnu_*.sql` 반영과 S3 업로드

## 프론트(A)가 한 일
- 상단바·문구에서 BDG2, 캠퍼스 선택, 미터 선택 제거. 미터·캠퍼스 상수는 `frontend/src/lib/campus.ts` 한 곳.
- 첫 화면에 3D 캠퍼스 맵(three.js). 정상 = 회색, 주의 = 노랑, 번호 = building_code. 건물 위치·크기는 `frontend/src/lib/campus-layout.ts` (가상 배치, 그림 기준 추정값).
- mock: `frontend/src/mock/pnu-buildings.json` (64개 건물, 월별 kWh). `NEXT_PUBLIC_MOCK=1` 로 확인.
