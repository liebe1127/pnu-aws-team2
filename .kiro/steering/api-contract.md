---
inclusion: fileMatch
fileMatchPattern: ["frontend/**/*", "backend/**/*.py"]
---

# API Contract (v2)

로컬: `http://127.0.0.1:8000` (backend/server.py). 배포: Lambda Function URL 하나. CORS 허용.
배포 시 요청 헤더 `x-api-key` (값은 환경변수 `TEAM2_API_KEY`, 로컬은 비어 있으면 검사 안 함).

## POST /ask
요청
```json
{"question": "지난주 전기 사용량 Top 5 건물", "userId": "u1",
 "history": [{"role": "user", "content": "..."}, {"role": "assistant", "content": "..."}]}
```
- `history`: 최근 대화 최대 6개 (프론트가 보관·전송). 후속 질문("왜?", "그거 비교해 줘") 해석용.

응답
```json
{
  "answer": "지난주 전기 사용량이 가장 많은 건물은 ...",
  "widgets": [WidgetSpec],
  "trace": [{"step": "classify", "tool": "llm", "input": "...", "output_summary": "intent=ranking", "ms": 812}],
  "intent": "ranking",
  "suggestions": ["이 건물 지난주 왜 많이 썼어?"],
  "pin_suggestion": null
}
```
- `trace`: 그래프 노드·도구 순서. SQL은 `input`에 그대로.
- `answer`: 줄바꿈(`\n`)으로 구분. 1줄 = 결론, `- `로 시작하는 줄 = 근거·원인 후보(최대 3줄), 마지막 `(기준: …)` 줄은 선택. 화면은 결론을 굵게, 나머지를 목록으로 보여 준다.
- `pin_suggestion`: 같은 종류 질문을 3번 이상 하면 `{"question": "..."}` → 프론트가 "대시보드에 고정할까요?" 표시.

## GET /briefing?userId=
접속 시 자동 브리핑 "오늘 볼 이상 3건". 응답 형식은 /ask와 같다.

## GET /meta
```json
{"today": "2017-12-15", "site": "Bull", "period": ["2016-01-01", "2017-12-31"],
 "meters": ["electricity", "steam", "chilledwater"],
 "buildings": [{"building_id": "Bull_education_Luke", "name": "Luke", "use": "College Classroom",
                "sqm": 1234.0, "cluster": "주간 강의형", "x_pct": 30.0, "y_pct": 40.0}],
 "data_quality": {"rows": 0, "buildings": 63, "missing_filled": 0, "outliers_flagged": 0}}
```

## 대시보드
- `POST /dashboard` `{"userId", "name", "questions": [str]}` → `{"dashboardId"}`
- `GET /dashboard?userId=` → `[{"dashboardId", "name", "questions", "createdAt"}]`
- `DELETE /dashboard?userId=&dashboardId=` → `{"ok": true}`
- 대시보드는 질문만 저장한다. 열 때 질문마다 `/ask`를 다시 불러 최신 결과를 그린다.

## IT관 디지털 트윈 (초안, 2026-11-20 — 팀 확정 전. 상세: `.kiro/specs/digital-twin/design.md`)
LLM을 부르지 않는 조회 API. 데이터는 모두 가상(`"virtual": true`)이다.
- **구현됨 (2026-11-20, B):** `GET /twin?start=YYYY-MM-DD&days=1..7` → `{"start": "2026-08-03T00:00", "hours": 168, "rooms": {room_id: [kWh × hours]}, "virtual": true, "source": "..."}`
  - 데이터: C의 `it_room_hourly` (2026-01-01 ~ 10-31, 방 176개). `/itgwan` 화면이 `NEXT_PUBLIC_ITGWAN_DATA_URL`로 읽는 형식 A와 같다
  - 기간 밖·형식 오류는 `400`. 아래 `rooms[].level` 등 확장 형식은 아직 초안
- `GET /twin?date=YYYY-MM-DD` → `{"building", "virtual", "date", "term", "floors": [{"floor", "height_m", "outline"}],
  "rooms": [{"room_id", "floor", "use", "area_m2", "shape", "kwh": [24], "level": [24], "scheduled": [24]}]}`
  - `level`: `normal` | `warn` | `alert` | `idle`. 하루치를 한 번에 줘서 시간 슬라이더는 추가 호출 없음
- `GET /twin/room?room_id=&date=` → `{"room_id", "use", "floor", "virtual", "date",
  "summary": {"day_kwh", "usual_kwh", "vs_usual_pct", "unscheduled_kwh"},
  "hourly": [{"hour", "kwh", "usual_kwh", "scheduled", "occupied", "power_state", "setpoint_c", "indoor_temp_c"}],
  "classes": [{"start", "end"}]}`
- 없는 방·날짜는 `404`, 형식이 틀리면 `400`

## WidgetSpec
```json
{"id": "w1", "type": "bar", "title": "지난주 전기 사용량 Top 5", "size": "md", "order": 1,
 "x": "building", "y": "kwh", "unit": "kWh",
 "data": [{"building": "Luke", "kwh": 1234.5}],
 "highlight": null, "note": null}
```
- `type`: `kpi` | `bar` | `line` | `table` | `campus_map` | `floorplan`
- `size`: `sm`(1칸) | `md`(2칸) | `lg`(전체 폭). `order`: 작은 수가 먼저.
- `y`: 문자열 또는 배열 (line 여러 series, 예: `["실제", "예상"]`)
- `highlight`: line에서 강조할 x 구간 `{"from": "2017-12-04", "to": "2017-12-10", "label": "이상 구간"}`
- `kpi`: `data` = `[{"label": "지난주 사용량", "value": 1234.5, "unit": "kWh", "delta_pct": 12.3, "sub": "작년 같은 주 대비"}]` (카드 여러 개 가능)
- `table`: `data` 행 배열, 열 순서 = `y` 배열(없으면 키 순서)
- `campus_map`: `data` = `[{"building_id", "name", "x_pct", "y_pct", "value", "level": "normal|warn|alert"}]`
- `floorplan` (트윈, 구현됨): `floor`, `data` = `[{"room_id", "name", "use", "x", "y", "w", "h", "value", "level"}]` (x·y·w·h = 층 안 0~1 비율, `level` = 그 달 실제 이상 판정), `highlight` = `{"room_id"}`. 방 위치 질문("어느 방이야?")에 쓴다
- 선택 규칙: 시간 흐름 = line, 항목 간 비교 = bar, 상세 수치 = table, 핵심 숫자 = kpi, 캠퍼스 전체 = campus_map

## 에러
`{"error": "메시지"}` + HTTP 4xx/5xx. 프론트는 error 필드가 있으면 토스트로 표시.
