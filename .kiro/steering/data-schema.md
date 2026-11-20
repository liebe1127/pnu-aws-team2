---
inclusion: fileMatch
fileMatchPattern: ["data_prep/**/*", "backend/**/*.py", "prompts/**/*"]
---

# Data Schema (v2)

두 층. 만드는 곳: `data_prep/build.py`(1층), `data_prep/busan.py`(2층) → `data/*.parquet`.
Athena 업로드용 변환·DDL 생성: `python data_prep/export_athena.py` → `data/athena/<테이블>/`, `infra/athena/<테이블>.sql`.
SQL은 Athena(Trino)·DuckDB 공통 문법만: `USING` 대신 `ON`, `ANY_VALUE` 대신 `MAX`, 요일은 `EXTRACT(DOW FROM ts)`(월~금 = 1~5).

## 1층 캠퍼스 (BDG2 Bull site Education 63개, 2016~2017, 기준일 = data/meta.json today)
| 테이블 | 단위 | 주요 열 |
|---|---|---|
| `energy_hourly` | 건물×미터×시간 | building_id, ts, meter(electricity/steam/chilledwater), value, is_outlier, air_temp |
| `energy_daily` | 건물×미터×일 | building_id, meter, date, kwh, expected_kwh, residual, residual_z, avg_temp, hdd, cdd, is_weekend, is_holiday, is_break, temp_part |
| `buildings` | 건물 | building_id, name, use, sqm, cluster, weekend_ratio, night_ratio, cool_sens, heat_sens, elec_kwh_2017, kwh_per_sqm_2017, base_load_kw, x_pct, y_pct |
| `load_shape` | 건물 | building_id, h00..h23 (평일 24시간 모양, 평균 1) |
| `model_coefs` | 건물×미터 | 기대 사용량 회귀 계수 |

- 기대 사용량 = Huber 회귀(난방도·냉방도(기준 18℃) + 주말 + 휴일 + 방학). residual_z > 3 = 이상.
- 패턴 묶음 = 24시간 곡선 + 주말/평일 비 + 야간/주간 비 + 기온 민감도 K-means 4개.
- 캠퍼스 맵 핀 위치는 가상 배치(BDG2 좌표가 site 하나뿐).

## 2층 부산대 정문 상권 (금정구 장전동, 실데이터)
| 테이블 | 출처 | 주요 열 |
|---|---|---|
| `bs_stores` | 소상공인 상가(상권)정보 2026-09 | store, category, subcategory, address, floor, lat, lng, lot |
| `bs_lots` | 위 집계 | lot, address, building_name, stores, main_category, food_share, x_pct, y_pct |
| `bs_subway_daily` / `bs_subway_hourly` | 부산교통공사 승하차 2026-01~09 | station, date, riders, is_term / hour, avg_riders |
| `bs_energy` | 건축HUB 건물에너지 API(월별) | lot, ym(YYYYMM 문자열), kind(electricity/gas), usage |

- 조인 키 `lot` = 법정동코드(10)-번(4)-지(4). 학기 = 3~6·9~12월, 방학 = 1·2·7·8월.
- 방학은 냉난방 성수기와 겹친다 → 건물 비교는 같은 업종 이웃 중앙값 대비로 한다.

## DynamoDB
`team2-dashboards`: PK userId, SK dashboardId(대시보드) 또는 `q#<ts>`(질문 이력, 고정 제안용). 대시보드는 질문만 저장.
