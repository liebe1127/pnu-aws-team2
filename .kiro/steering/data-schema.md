---
inclusion: fileMatch
fileMatchPattern: ["data_prep/**/*", "backend/**/*.py", "prompts/**/*"]
---

> **2026-11-20 전환안(제안, 팀 공유 필요)**: 시각화 데이터는 BDG2 대신 부산대 장전캠퍼스(`pnu_건물별 데이터_20261120`)를 쓴다. 아래 "부산대 장전캠퍼스" 절이 새 기준이고, 그 아래 BDG2 절은 전환 전 기록이다. 전환 요청 목록: docs/pnu-migration-requests.md

# Data Schema (v2)

만드는 곳: `data_prep/build.py` → `data/*.parquet`. 범위는 BDG2 캠퍼스만 (부산·상권 데이터는 2026-11-20 범위에서 제외).
Athena 업로드용 변환·DDL 생성: `python data_prep/export_athena.py` → `data/athena/<테이블>/`, `infra/athena/<테이블>.sql`.
SQL은 Athena(Trino)·DuckDB 공통 문법만: `USING` 대신 `ON`, `ANY_VALUE` 대신 `MAX`, 요일은 `EXTRACT(DOW FROM ts)`(월~금 = 1~5).

## 부산대 장전캠퍼스 (가상 데이터 · 2026-01 ~ 2026-10 · 기준일 2026-10-31)

원본: `pnu_건물별 데이터_20261120/` (meta_pnu.json: 전남대 실측 월 사용량 + 부산대 2026 학사일정·기온·연면적 기반 가상 데이터). 단위 kWh, 전기 단일 미터, 건물 64개.
Athena DDL: `infra/athena/pnu_*.sql`. IT관 방 데이터(`it_room_*`, `it_rooms`)는 보류.

| 테이블 | 단위 | 열 |
|---|---|---|
| `pnu_buildings` | 건물 | building_code, name, sqm, cnu_group, cnu_member, match_basis, assumed, k, floors("지하/지상"), built_year |
| `pnu_monthly` | 건물×월 | building_code, month, kwh |
| `pnu_daily` | 건물×일 | building_code, date, kwh, day_type, term |
| `pnu_hourly` | 건물×시간 | building_code, ts(KST), kwh |

- `building_code` = 캠퍼스 지도 번호. 값에 `410-1`, `703-1` 이 있어 문자열로 다룬다.
- 없는 것(BDG2 대비): meter, 기대 사용량, residual, 좌표. 기대 사용량·주의 판정은 데이터 쪽(C)이 정한다.
- 주의(`level=warn`) 제안 규칙: 월 사용량이 앞뒤 달 평균의 1.4배 이상인 달이 있으면 주의 (양 끝 달 제외). 현재 데이터에서는 405(5월, 1.83배), 515(6월, 1.49배), 420(8월, 1.42배). 시연 시나리오 A2(405, 5월 ×2)와 일치.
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
