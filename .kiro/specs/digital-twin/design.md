# Design: digital-twin

## 흐름
```
[C] 층별 도면 ─┐
[C] 시간표 ────┼─▶ data_prep/build_twin.py ─▶ data/athena/twin_*/ + twin_floors.json ─▶ (파일 전달) ─▶ [B] 06_data_tables.sh ─▶ Athena
[BDG2] Moose_education_Marina 시간 사용량 ─┘

브라우저 ─▶ CloudFront (Next.js, three.js 3D)
   │  처음 1번: GET /twin?date=  (층·방 도형 + 하루치 방 상태)
   │  방 클릭:  GET /twin/room?room_id=&date=  (24시간 상세)
   │  질문:     POST /ask  ("303호 왜 켜져 있어?")
   ▼
Lambda team2-api ─ handler.py [B] ─▶ backend/tools/twin.py [C] ─▶ Athena twin_* 테이블
                               └─▶ agent.py [D] (트윈 질문 → twin 도구 → floorplan 위젯)
```

## 데이터 (C가 만들고 B가 올림)
| 테이블 / 파일 | 단위 | 열 | 비고 |
|---|---|---|---|
| `twin_floors.json` | 건물 | `building, bdg2_id, virtual, floors:[{floor, height_m, outline:[[x,y]...]}]` | 층 외곽선 (3D 쌓기용). 좌표 단위 m, 원점 = 건물 남서쪽 |
| `twin_rooms` | 방 | `room_id, floor, use, area_m2, idu_id, shape` | `shape` = 꼭짓점 JSON 문자열 `[[x,y],...]` (사각형이면 4점) |
| `twin_schedule` | 방×수업 | `room_id, weekday(0=월), start_hhmm, end_hhmm, term` | 시간표 원본 형태 (개인 정보 없음) |
| `twin_room_hourly` | 방×시간 | `room_id, ts, kwh, scheduled, occupied, power_state, setpoint_c, indoor_temp_c` | 기간 = D1 (기본 2017-09-01 ~ 2017-12-22). 방 약 60개 × 약 2,700시간 ≈ 16만 행 |
- `scheduled` = 시간표상 수업 시간 여부, `occupied` = 가상 재실 (수업 시간 + 약간의 자습·연구 시간)
- 규칙: 같은 `ts`의 `kwh` 합 = `Moose_education_Marina`의 그 시각 실제 전기 사용량
- 이상 시나리오: 실제 이상 시각(예: 12/09~10 주말)에 수업 없는 방 1~2개가 켜진 것으로 배분 (C 기존 방식: 303 실습실, 309 세미나실)
- 시각은 현지 시각 그대로, 날짜는 D1 기준

## API (api-contract.md에 추가, LLM 없음)
### GET /twin?date=YYYY-MM-DD
처음 1번 호출. 슬라이더용으로 하루치 상태를 한 번에 준다.
```json
{"building": "IT관", "virtual": true, "date": "2017-12-11", "term": "가상 학기 2017-2",
 "floors": [{"floor": 3, "height_m": 3.6, "outline": [[0,0],[60,0],[60,18],[0,18]]}],
 "rooms": [{"room_id": "303", "floor": 3, "use": "실습실", "area_m2": 96, "shape": [[40,0],[50,0],[50,9],[40,9]],
            "kwh": [0.4, 0.4, "...24개"], "level": ["normal", "...24개"], "scheduled": [false, "...24개"]}]}
```
- `level`: `normal` | `warn` | `alert` | `idle`(미사용). 계산 = 평소(같은 요일 최근 4주 평균) 대비 + 수업 여부. 규칙은 `twin.py`에 하나로 둔다.
- 크기: 방 60개 × 24 → 약 30~50KB

### GET /twin/room?room_id=303&date=YYYY-MM-DD
```json
{"room_id": "303", "use": "실습실", "floor": 3, "virtual": true, "date": "2017-12-11",
 "summary": {"day_kwh": 41.2, "usual_kwh": 18.5, "vs_usual_pct": 122.7, "unscheduled_kwh": 27.9},
 "hourly": [{"hour": 0, "kwh": 0.4, "usual_kwh": 0.3, "scheduled": false, "occupied": false,
             "power_state": "off", "setpoint_c": null, "indoor_temp_c": 19.5}],
 "classes": [{"start": "09:00", "end": "10:15"}]}
```
- 목표 응답 2초 이내 (Athena 쿼리 1~2번). 느리면 `twin_room_hourly`를 날짜로 파티션

### WidgetSpec `floorplan` (에이전트 답변용)
`{"type": "floorplan", "title": "IT관 3층 (가상)", "size": "lg", "floor": 3, "data": [{"room_id", "shape", "use", "value", "level"}], "highlight": {"room_id": "303"}}`

## 화면 (A)
- 라이브러리: three.js + @react-three/fiber + @react-three/drei (OrbitControls). 정적 export 그대로 가능, 클라이언트 컴포넌트로만
- 3D: 층 `outline`을 `height_m`만큼 올려 쌓고, 방 `shape`를 바닥 판으로 그려 `level` 색 (색은 기존 상태 토큰 재사용)
- 층 클릭 → 카메라가 그 층 위로 이동, 위아래 층 반투명
- 방 클릭 → 오른쪽 상세 패널 (`/twin/room`): KPI 3개(하루 합계, 평소 대비 %, 수업 외 사용량) + 24시간 선 차트(실제 실선·평소 점선, 수업 시간 음영) + IDU 표 + "이 방 왜 그래?" 버튼
- 시간 슬라이더 0~23시 + 재생 버튼: `/twin` 응답의 배열 인덱스만 바꿈 (추가 호출 없음)
- "가상 데이터 · 가상 학기 2017-2" 배지 고정, WebGL 없으면 2D 평면도(SVG)로 대체
- 화면 위치: 상단 탭 "IT관 트윈" 또는 첫 화면 (팀 결정, 기존 대시보드는 유지)

## 백엔드
| 파일 | 담당 | 할 일 |
|---|---|---|
| `backend/tools/twin.py` | C | `twin_day(date)`, `room_detail(room_id, date)`, `twin_anomalies(date, floor)` — 숫자 계산 전부 여기 |
| `backend/handler.py` | B | `GET /twin`, `GET /twin/room` 경로 → twin.py 호출, 400/404 처리 |
| `backend/agent.py`, `db.py` | D | intent `twin`(트윈 질문) 추가 → `twin_anomalies`/`room_detail` → `floorplan` 위젯, 스키마 설명에 twin 테이블 |

## 결정과 이유
- **트윈 API는 LLM 없이:** 클릭마다 에이전트를 부르면 8~13초·비용 발생. 질문은 기존 `/ask`로 분리
- **하루치를 한 번에:** 슬라이더가 서버를 안 부르게. 방 60개 × 24시간이면 수십 KB
- **방별 합계 = 실제 사용량:** 가상이지만 건물 전체 숫자는 BDG2 실제값이라 기존 1~6번 답변과 숫자가 맞물림
- **도형은 사각형/꼭짓점으로 단순화:** 도면 이미지를 그대로 쓰지 않음 (용량·저작권·클릭 판정)
- **IT관 하나만:** 591개 건물 3D는 무겁고 좌표도 가상. 한 건물을 깊게 보여 주는 쪽이 데모 효과가 큼

## 위험
| 위험 | 대응 |
|---|---|
| H+18 기능 동결 전에 다 못 끝냄 | 1차(3D + 방 상세)와 2차(슬라이더 재생, 제어 시뮬레이션) 분리 |
| 도면 정리에 시간이 오래 걸림 | 1차는 대표 층 2~3개만, 나머지 층은 외곽선만 |
| 3D 성능 (노트북·녹화) | 방 수 적음(약 60개)이라 문제 적음. 그림자·후처리 효과 쓰지 않기 |
| "디지털 트윈"이 실제 연동처럼 들림 | 화면·발표에서 "가상 데이터 기반 시각화"라고 명시 |
