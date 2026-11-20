---
inclusion: fileMatch
fileMatchPattern: ["data_prep/**/*", "backend/**/*.py", "prompts/**/*"]
---

# Data Schema (v2)

만드는 곳: `data_prep/build.py` → `data/*.parquet`. 범위는 BDG2 캠퍼스만 (부산·상권 데이터는 2026-11-20 범위에서 제외).
Athena 업로드용 변환·DDL 생성: `python data_prep/export_athena.py` → `data/athena/<테이블>/`, `infra/athena/<테이블>.sql`.
SQL은 Athena(Trino)·DuckDB 공통 문법만: `USING` 대신 `ON`, `ANY_VALUE` 대신 `MAX`, 요일은 `EXTRACT(DOW FROM ts)`(월~금 = 1~5).

## 캠퍼스 (BDG2 Education 591개 · site 15개, 2016~2017, 기준일 = data/meta.json today)

생성: `python data_prep/build.py --bdg2 <BDG2 저장소>/data` (cleaned 미터 사용, 약 1분).
단위가 kWh가 아닌 건물×미터(시간당 1 kWh/m² 초과가 절반 이상: 냉수 23·온수 19·가스 3)는 뺀다. 전기가 평소(양수 중앙값)의 2% 미만으로 24시간 넘게 이어지면 멈춘 계량기로 보고 is_outlier. 날씨·공휴일(US/GB/IE)은 site별.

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
