---
inclusion: fileMatch
fileMatchPattern: ["data_prep/**/*", "backend/**/*.py", "prompts/**/*"]
---

> **2026-11-20 전환안(제안, 팀 공유 필요)**: 시각화 데이터는 BDG2 대신 부산대 장전캠퍼스(`pnu_건물별 데이터_20261120`)를 쓴다. 아래 "부산대 장전캠퍼스" 절이 새 기준이고, 그 아래 BDG2 절은 전환 전 기록이다. 전환 요청 목록: docs/pnu-migration-requests.md

# Data Schema (v2)

만드는 곳: `data_prep/build.py` → `data/*.parquet`. 범위는 BDG2 캠퍼스만 (부산·상권 데이터는 2026-11-20 범위에서 제외).
Athena 업로드용 변환·DDL 생성: `python data_prep/export_athena.py` → `data/athena/<테이블>/`, `infra/athena/<테이블>.sql`.
SQL은 Athena(Trino)·DuckDB 공통 문법만: `USING` 대신 `ON`, `ANY_VALUE` 대신 `MAX`, 요일은 `EXTRACT(DOW FROM ts)`(월~금 = 1~5).

## 부산대 장전캠 가상 데이터 (전기·가스, 2026-01-01~10-31, 월·일·시간, 기준일 = 2026-10-31)

생성(C): `python data_prep/build_pnu.py --src <자료 폴더>` → `data/pnu/` → `export_athena.py` → B에게 `pnu_for_B_<날짜>.zip`. 앱 입력: `data_prep/import_pnu.py` (근거·가정은 `.kiro/specs/pnu-synthetic-data/design.md`). 모든 값은 **가상 데이터**, 답변·화면에 meta_pnu.json의 label ("가상 데이터 (부산대 장전캠 실측 월 총량·모양 + 전남대 건물 비율 + BDG2 하루 기록 기반)") 표시.
`month`는 문자열 `'2026-01'` 형식 (Athena 예약어라 SQL에서는 `"month"`로 감싼다). `meter` = electricity | gas, 단위 kWh (가스도 kWh 환산값). IT관 방 테이블은 전기만. `ts`는 한국 시각, 그 시간의 시작 (예: 09:00 = 9~10시).
캠퍼스 월 총량·모양: 국토부 건물에너지 장전동 산30 실측(2026-01~07, 8~10월은 2025년 같은 달 × 올해 증감률). 전기는 월별 모양만 실측에 맞춤(규모는 전남대 기반), 가스는 실측 × 64개 건물 연면적 몫.
일·시간 값은 월 값을 나눈 것 (월 합계 그대로): 날·시간 모양은 건물마다 짝지은 BDG2 대학 건물(부산과 기후 비슷한 사이트)의 실제 하루 기록 중 그날 부산 기온과 가장 가까운 날, IT관 수업 부하는 실제 시간표 30분 슬롯.

| 테이블 | 단위 | 주요 열 |
|---|---|---|
| `pnu_buildings` | 건물 (64) | building_code('102' = IT관), name, sqm, cnu_group, cnu_member, match_basis, assumed, k, floors, built_year |
| `pnu_monthly` | 건물×미터×월 | building_code, meter, month, kwh |
| `pnu_daily` | 건물×미터×일 | building_code, meter, date, kwh, day_type(평일/주말/공휴일), term(1학기/여름계절수업/2학기/방학), avg_temp |
| `pnu_hourly` | 건물×미터×시간 | building_code, meter, ts, kwh, air_temp |
| `it_rooms` | IT관 방 (176) | room_id, floor, name, use, x, y, w, h (층 외곽 기준 비율 0~1), area_sqm |
| `it_room_monthly` | 방×월 | room_id, month, kwh, class_hours (그 달 수업 시간, 논문연구 0.3 가중) |
| `it_room_daily` | 방×일 | room_id, date, kwh, class_hours, day_type, term, avg_temp |
| `it_room_hourly` | 방×시간 | room_id, ts, kwh |

- 매월·매시간 IT관 방 합계 = IT관(102) 값. 일 합계 = 월 값, 시간 합계 = 일 값.
- room_id는 도면 번호 ('310'). 층마다 있는 화장실 등 이름 방은 '4F 남화장실'처럼 층을 붙인다.
- 기온(℃) = 부산대 장전 위치 ERA5 시간값을 기상청 부울경 2026 월평균에 맞춘 것 (관측소 값 아님).
- 심은 이상 정답: `data/pnu/anomalies.json` (A1 IT관 310호 8월 내내 24시간 켜짐, A3 IT관 3~10층 냉난방 10/19~31 수업 없는 시간에도 가동 — 2026-11-21 A2 제2공학관 5월은 뺐다). 정답지 `tests/golden/golden_pnu.jsonl` (14문항).
- `building_code` = 캠퍼스 지도 번호. 값에 `410-1`, `703-1` 이 있어 문자열로 다룬다.
- 전기만 볼 때는 `WHERE meter = 'electricity'` (2026-11-20부터 가스 행이 같이 있음).
- 주의(`level=warn`) 제안 규칙: 전기 월 사용량이 앞뒤 달 평균의 1.4배 이상인 달이 있으면 주의 (양 끝 달 제외). 현재 데이터: 515(6월 1.54배·8월 1.46배), 420(8월, 1.42배). 시연 시나리오는 A3(IT관 10월 지난주, 일·시간 단위로 잡힘).
- 3D 지도 좌표는 프론트 `campus-layout.ts` 가 가진다 (가상 배치).

## 캠퍼스 (BDG2 Education 591개 · site 15개, 2016~2017, 기준일 = data/meta.json today)

생성: `python data_prep/build.py --bdg2 <BDG2 저장소>/data` (cleaned 미터 사용, 약 1분).
단위가 kWh가 아닌 건물×미터(시간당 1 kWh/m² 초과가 절반 이상: 냉수 23·온수 19·가스 3)와 0 근처만 찍힌 멈춘 계량기는 뺀다. 날씨·공휴일(US/GB/IE)은 site별.

| 테이블 | 단위 | 주요 열 |
|---|---|---|
| `energy_hourly` | 건물×미터×시간 | building_id, ts, meter(electricity/steam/chilledwater/hotwater/gas), value, is_outlier, air_temp |
| `energy_daily` | 건물×미터×일 | building_id, meter, date, kwh, expected_kwh, residual, residual_z, avg_temp, hdd, cdd, is_weekend, is_holiday, is_break, temp_part |
| `buildings` | 건물 | building_id, name, site_id, use, sqm, cluster, weekend_ratio, night_ratio, cool_sens, heat_sens, elec_kwh_2017, kwh_per_sqm_2017, base_load_kw, x_pct, y_pct |
| `load_shape` | 건물 | building_id, h00..h23 (평일 24시간 모양, 평균 1) |
| `model_coefs` | 건물×미터 | 기대 사용량 회귀 계수 |

- 기대 사용량 = Huber 회귀(난방도·냉방도(기준 18℃) + 주말 + 휴일 + 방학). residual_z > 3 = 이상.
- 패턴 묶음 = 24시간 곡선 + 주말/평일 비 + 야간/주간 비 + 기온 민감도 K-means 4개.
- 캠퍼스 맵 핀 위치는 가상 배치(BDG2 좌표가 site 하나뿐).

## DynamoDB
`team2-dashboards`: PK userId, SK dashboardId(대시보드) 또는 `q#<ts>`(질문 이력, 고정 제안용). 대시보드는 질문만 저장.
