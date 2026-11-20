---
inclusion: fileMatch
fileMatchPattern: ["data_prep/**/*", "backend/**/*.py", "prompts/**/*"]
---

# Data Schema

열 이름은 C가 관리한다. 바꾸면 팀에 공유.

## 원본 (BDG2 `data/meters/cleaned`, `weather`, `metadata`)
- 기간 2016-01-01 ~ 2017-12-31, 1시간 간격, timestamp는 각 사이트 현지 시각
- Education 건물 617개, 사이트 15개 (Rat 111, Lamb 83, Bear 67 ...). sqm 결측 없음
- 미터별 Education 건물 수: electricity 604, chilledwater 234, steam 147, gas 100, hotwater 81, water 50, irrigation 4, solar 3
- 원본은 wide 형식 (열 = building_id). long 형식으로 바꿔 결측 행은 버린다 → 약 2천만 행
- building_id 형식: `<site>_<use>_<이름>` (예: `Rat_education_Angelica`)

## Athena 테이블 (S3 Parquet)
| 테이블 | 단위 | 주요 컬럼 | 쓰는 항목 |
|---|---|---|---|
| `team2_energy` | 건물×시간×미터 | timestamp, building_id, site_id, meter, value, kwh_per_sqm, air_temp, primary_use, sub_use, sqm, is_outlier | 1, 2, 3 |
| `team2_energy_daily` | 건물×일×미터 | date, building_id, site_id, meter, total_kwh, kwh_per_sqm, avg_temp, hours, is_holiday, is_weekend | 2, 3 |
| `team2_building` | 건물 | building_id, site_id, primary_use, sub_use, sqm, lat, lng, timezone, year_built, meters | 1, 5, 7 |
| `team2_daily_model` | 건물×일×미터 | building_id, site_id, meter, date, actual_kwh, expected_kwh, residual, residual_z, avg_temp, is_holiday, is_weekend | 4 |
| `team2_building_profile` | 건물 (전기 기준) | building_id, site_id, primary_use, sub_use, sqm, cluster_id, avg_daily_kwh, kwh_per_sqm, usage_pctl, base_load, peak_load, weekend_ratio, slope_per_degc, heating_slope | 4, 5 |
| `team2_idu_status` (가상) | IDU×시간 | timestamp, building_id, room_id, idu_id, power_state, setpoint_c, indoor_temp_c, power_kwh, occupied | 7, 8 |

### 컬럼 정의
- `timestamp`: timestamp, 현지 시각. `date`: date (현지 날짜)
- `meter`: electricity | chilledwater | steam | hotwater | gas (에너지 미터만. water·irrigation·solar는 넣지 않는다)
- `value`: BDG2 cleaned 값 그대로, 단위 kWh
- `kwh_per_sqm` = value / sqm. `total_kwh`는 is_outlier 제외 합계
- `meters` (team2_building): 그 건물에 있는 미터 목록, 쉼표 구분 (예: `electricity,chilledwater`)
- `air_temp`, `avg_temp`: 사이트 airTemperature (°C), 결측은 앞뒤 값으로 보간
- `primary_use`: 모두 `Education`. `sub_use`: BDG2 sub_primaryspaceusage (College Classroom, College Laboratory, K-12 School ...)
- `hours`: 그날 값이 있는 시간 수 (24 미만이면 일 합계가 작게 나온다)
- `is_weekend`: 토·일. `is_holiday`: 사이트 국가(US/UK/IE) 공휴일. 방학은 포함하지 않는다
- `is_outlier`: 건물×미터별 99분위의 5배를 넘거나, 시간당 1 kWh/m²를 넘는 값 (BDG2 cleaned에도 시간당 22만 kWh 같은 값이 남아 있다). 기준은 `data_prep/build_energy.py`
- 단위가 kWh가 아닌 건물×미터는 테이블에서 뺐다 (이상치가 절반 넘는 경우: 냉수 23, 온수 19, 가스 3. 대부분 Eagle 사이트)
- 계량기가 멈춰 0 근처만 찍힌 건물×미터는 `team2_daily_model`·`team2_building_profile`에서 뺐다 (`team2_energy`에는 남아 있다)
- `expected_kwh`: 건물×미터별 회귀 (난방·냉방 도일 기준 18°C + 주말 + 공휴일 + 월). 월이 방학 같은 계절 변화를 흡수한다. 기준일(2017-12-15)까지, 하루 20시간 이상 값이 있는 날만
- `residual` = actual − expected. `residual_z`: residual ÷ (1.4826 × MAD, 하한은 평소 사용량의 5%). |z| > 3이면 이상으로 본다 (전기 약 2%, 다른 미터 4~8%)
- `cluster_id`: 면적당 사용량, 주말/평일 비율, 기저/피크 비율, 냉방 민감도로 묶은 군집 (0~5). 유사 건물 = 같은 cluster_id
- `usage_pctl`: 같은 군집 안에서 kwh_per_sqm 분위 (0~1, 클수록 많이 씀)
- `base_load`, `peak_load`: 시간당 전기 5·95분위 (kWh/h). `slope_per_degc`: 18°C 위 1°C당 늘어나는 하루 전기 (kWh/일). `heating_slope`: 18°C 아래 1°C당
- 파티션: `team2_energy`는 `meter`로 나눈다. 쿼리에 `meter` 조건을 꼭 넣는다 (Athena 스캔 1GB 상한)
- 규모: team2_energy 1,820만 행 (193MB), team2_energy_daily 77만 행, team2_building 617행
- 규모 (분석): team2_daily_model 67만 행, team2_building_profile 557 건물 (전기가 없거나 멈춘 60개 제외)

## 분석 tool (`backend/tools/analytics.py`, D의 agent에 등록)
- `find_anomalies(start_date, end_date, meter, limit)`: 기간 안 |z|>3 건물, 초과 kWh·이상일 수
- `explain_anomaly(building_id, date, meter)`: 기온 보정 초과율, 유사 건물 중 분위, 새벽 기저 대비 배수, 직전 7일 대비 → `reasons` 목록
- `similar_buildings(building_id, limit)`: 같은 cluster_id에서 면적이 가까운 건물, 중앙값 대비 %
- 반환 `{"summary", "rows", "sql"}`. `rows`는 WidgetSpec `data`로, `sql`은 `trace`에 그대로 쓴다. `analytics.TOOLS`로 한 번에 등록
- 로컬 확인: `python data_prep/try_analytics.py` (LOCAL_PARQUET_DIR로 DuckDB 실행, AWS 불필요)
- 생성: `python data_prep/build_energy.py --bdg2 <BDG2 data 폴더>` → `build_model.py` → `build_virtual.py` → `data_prep/output/`. 테이블 등록 SQL은 `data_prep/athena_ddl.sql`

## DynamoDB
`team2-dashboards`: PK userId, SK dashboardId, name, questions, widgets

## 가상 데이터 (7, 8번)
- IT관 = `Moose_education_Marina` (대학 강의동 6,000㎡). 캠퍼스 = BDG2 Moose 사이트 중 전기 미터가 있는 13개 건물
- `team2_idu_status`: IT관 3층 방 11개, 2017-11-15 ~ 2017-12-15, 8,184행. 매시 방별 power_kwh 합계 = IT관 실제 전기 값
- 이상 모델이 z>2로 본 날의 초과분은 비어 있는 303 실습실·309 세미나실에 간다 (예: 12/09~10 주말 새벽 가동). OFF 방에도 환기·대기전력 몫이 조금 있다
- `power_state`: ON | OFF. `setpoint_c`·`indoor_temp_c`: °C

## 정적 JSON (data_prep/static/ 에서 만들고 A가 frontend/public/ 에 복사)
- `campus_pins.json`: `[{name, bdg2_id, x_pct, y_pct, use}]`. BDG2 좌표는 익명화돼 모두 같아서 x_pct·y_pct는 5열 격자 임시 배치 → 지도 이미지에 맞게 A가 고친다
- `floorplan.json`: `{building: "IT관", bdg2_id, floor: 3, virtual: true, rooms: [{room_id, use, x, y, w, h, idu_id}]}`. x·y·w·h는 층 평면 0~100 좌표

## 쿼리 규칙
- 일·주 단위 질문은 `team2_energy_daily`를 먼저 쓴다 (시간 단위 테이블은 느림).
- `meter` 값: electricity, chilledwater, hotwater 등 BDG2 미터 이름 그대로
- `is_outlier = true` 행은 합계에서 제외
- 이상 탐지 회귀는 기온 + is_holiday + is_weekend를 함께 쓴다 (방학·주말 오탐 방지).
- 가상 IDU 데이터의 방별 합계 = 해당 건물 BDG2 실제 미터 값
