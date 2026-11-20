---
inclusion: fileMatch
fileMatchPattern: ["data_prep/**/*", "backend/**/*.py", "prompts/**/*"]
---

# Data Schema

열 이름은 BDG2 샘플을 확인한 뒤 C가 이 파일을 갱신한다. 바꾸면 팀에 공유.

## Athena 테이블 (S3 Parquet)
| 테이블 | 단위 | 주요 컬럼 | 쓰는 항목 |
|---|---|---|---|
| `team2_energy` | 건물×시간×미터 | timestamp, building_id, meter, value, kwh_per_sqm, air_temp, primary_use, sqm, site_id, is_outlier | 1, 2, 3 |
| `team2_energy_daily` | 건물×일×미터 | date, building_id, meter, total_kwh, kwh_per_sqm, avg_temp, is_holiday, is_weekend | 2, 3 |
| `team2_daily_model` | 건물×일 | building_id, date, actual_kwh, expected_kwh, residual, residual_z | 4 |
| `team2_building_profile` | 건물 | building_id, slope_per_degc, base_load, cluster_id, primary_use, sqm | 4, 5 |
| `team2_idu_status` (가상) | IDU×시간 | timestamp, idu_id, power_state, setpoint_c, indoor_temp_c, power_kwh, occupied | 7, 8 |

## DynamoDB
`team2-dashboards`: PK userId, SK dashboardId, name, questions, widgets

## 정적 JSON (frontend/public/)
- `campus_pins.json`: `[{name, bdg2_id, x_pct, y_pct, use}]`
- `floorplan.json`: `{building: "IT관", floor, rooms: [{room_id, use, x, y, w, h, idu_id}]}`

## 쿼리 규칙
- 일·주 단위 질문은 `team2_energy_daily`를 먼저 쓴다 (시간 단위 테이블은 느림).
- `meter` 값: electricity, chilledwater, hotwater 등 BDG2 미터 이름 그대로
- `is_outlier = true` 행은 합계에서 제외
- 이상 탐지 회귀는 기온 + is_holiday + is_weekend를 함께 쓴다 (방학·주말 오탐 방지).
- 가상 IDU 데이터의 방별 합계 = 해당 건물 BDG2 실제 미터 값
