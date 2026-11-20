---
inclusion: fileMatch
fileMatchPattern: ["frontend/**/*", "backend/**/*.py"]
---

# API Contract

Lambda Function URL 하나, endpoint 3개. CORS 허용, 인증 NONE (해커톤용).

## POST /ask
요청
```json
{"question": "지난주 전기 사용량 Top 5 건물", "userId": "u1"}
```
응답
```json
{
  "answer": "지난주 전기 사용량이 가장 많은 건물은 ...",
  "widgets": [WidgetSpec],
  "trace": [{"tool": "run_query", "input": "SELECT ...", "output_summary": "5 rows"}]
}
```

## POST /dashboard
요청 `{"userId", "name", "questions": [str], "widgets": [WidgetSpec]}` → 응답 `{"dashboardId"}`

## GET /dashboard?userId=
응답 `[{"dashboardId", "name", "questions", "widgets"}]`

## WidgetSpec
```json
{"type": "bar", "title": "지난주 전기 사용량 Top 5", "x": "building_id", "y": "total_kwh", "data": [{"building_id": "...", "total_kwh": 0}]}
```
- `type`: `bar` | `line` | `table` | `campus_map` | `floorplan`
- `y`: 문자열 또는 배열 (line에서 여러 series)
- 선택 규칙: 시간 흐름 = line, 항목 간 비교 = bar, 상세 수치 = table, 방 위치 = floorplan, 캠퍼스 전체 = campus_map
- `trace`는 agent가 부른 tool 순서를 화면에 보여 주는 용도 (실행한 SQL 포함)

## 에러
`{"error": "메시지"}` + HTTP 4xx/5xx. 프론트는 error 필드가 있으면 토스트로 표시.
