---
inclusion: fileMatch
fileMatchPattern: ["frontend/**/*", "backend/**/*.py"]
---

# API Contract (v3 · 부산대 장전캠퍼스)

> 2026-11-20 BDG2 → 부산대 장전캠퍼스(전기 단일 미터) 전환안. 변경 시 팀 공유 필요 (docs/pnu-migration-requests.md).

로컬: `http://127.0.0.1:8000` (backend/server.py). 배포: `https://<cloudfront>/api/` (2026-11-20 보안 수정, `infra/.api_url`).
- 아래 경로는 모두 이 기준 주소 뒤에 붙는다. 예: 배포 `POST https://<cloudfront>/api/ask`, 로컬 `POST http://127.0.0.1:8000/ask`.
  서버(Lambda)는 앞의 `/api`를 떼고 처리하므로 `/ask`와 `/api/ask`는 같다.
- CloudFront가 Lambda Function URL로 넘길 때 비밀 헤더 `x-origin-verify`를 붙인다. Lambda에 `TEAM2_ORIGIN_SECRET`이 설정돼 있으면
  이 헤더가 없거나 틀린 요청(= Function URL 직접 호출)은 `401 {"error": "직접 호출은 허용되지 않습니다"}`. `/health`는 예외.
  프론트는 이 헤더를 보내지 않는다(브라우저에 비밀을 두지 않음). 화면은 같은 출처라 CORS가 필요 없고, Function URL CORS는 CloudFront 주소만 허용.
- `x-api-key`: 서버에 `TEAM2_API_KEY`가 있을 때만 검사(401). 화면 빌드에는 넣지 않는다(`NEXT_PUBLIC_API_KEY` 제거, 공개 JS에 노출되기 때문). 스크립트·curl용.
- 요청 본문은 32KB까지. 넘으면 `413`. 본문이 JSON 객체가 아니면 `400`.
- 모든 응답(오류 포함)에 `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`.
- `GET /health` → `{"ok": true}` (설정값은 알리지 않는다).
- 자유 SQL(`sql` 도구) 검사: SELECT 하나만, CROSS JOIN 금지, JOIN 4개까지, 서브쿼리 3단계까지, 4000자까지. 어기면 실행하지 않고 오류로 답한다.

## POST /ask
요청
```json
{"question": "최근 달 전기 사용량 Top 5 건물", "userId": "u1",
 "history": [{"role": "user", "content": "..."}, {"role": "assistant", "content": "..."}],
 "context": {"building_code": "102"}}
```
- `history`: 최근 대화 최대 6개 (프론트가 보관·전송). 후속 질문("왜?", "그거 비교해 줘") 해석용.
  서버는 `role`이 `user`/`assistant`인 항목만 쓰고, 최근 6개, `content`는 각 300자로 자른다(넘어도 오류 없이 자름).
- `question`: 500자까지 쓴다(넘는 부분은 자름). 프론트는 질문 문장을 바꾸지 않고 그대로 보낸다(화면 맥락은 `context`로).
- `context` (선택, 2026-11-21): 화면이 지금 보고 있는 것. `building_code` = 3D로 열어 둔 건물 번호(예: IT관 `"102"`).
  - 질문에 대상 건물이 없을 때만 그 건물로 해석한다("9층에서 가장 많이 쓰는 방?" → IT관 호실 순위). 질문이 건물을 직접 말하거나 캠퍼스 전체("캠퍼스", "전체", "어느 건물", "이상한 건물" 등)를 물으면 무시한다. 호실 번호("310호")는 같은 번호의 건물로 보지 않는다.
  - 모르는 번호·형식이 틀린 값은 오류 없이 무시한다.
  - `context`가 있으면 미리 계산된 답을 쓰지 않고 실시간으로 답한다.
  - 모든 화면이 같은 `POST /ask`·같은 에이전트 경로를 쓴다. 화면에 따라 다른 것은 이 `context`뿐이다.
- Bedrock Guardrail이 질문·도구 결과·답변을 막으면 `answer` = 차단 문구, `widgets` = `[]`, `focus` = `null`, trace의 `tool` = `guardrail`.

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
- 추천 조치 (2026-11-21, D): 원인 조사(`intent` = `explain` 건물, `room` IT관 호실) 응답에 `table` 위젯 `"<대상> 추천 조치 (가정 시나리오)"`(size `lg`)가 붙는다.
  - 열 = `y`: `["순위", "조치", "근거", "월 절감 kWh", "월 절감 원"]`. 조치는 최대 3개, 효과(절감)는 1순위에만 있고 나머지는 `null`. 원은 전기만. `note` = 효과 계산 기준·가정 단가.
  - 효과 기준: 건물 = 예상 초과분 전부를 줄일 때(상한, 초과분 ÷ 측정일 × 30일), 호실 = 학기 최고 달 수준까지만 낮출 때(하한). 급증이 아니면(`caveat`) 효과를 내지 않는다.
  - `answer`의 마지막 `- ` 줄 = `- 권장: <1순위 조치>`. `trace`에 `{"step": "advise", "tool": "rule"}`(LLM 호출 없음). 실제 제어는 하지 않는다.
  - "어떻게 해야 해?", "대책은?" 후속 질문은 직전 원인 조사의 대상·기간으로 다시 조사해 같은 표를 준다.
- `pin_suggestion`: 같은 종류 질문을 3번 이상 하면 `{"question": "..."}` → 프론트가 "대시보드에 고정할까요?" 표시.
- `precomputed` (선택): 배포 때 미리 계산한 답이면 `true` (`/ask`의 브리핑 후보·추천 질문, `/briefing`). 이때 `trace`의 `ms`는 배포 때 실행 시간이다. `/ask`는 `history`의 사용자 질문이 모두 미리 계산된 질문일 때만 미리 답을 쓰고, 사용자가 직접 쓴 질문이 있으면 실시간으로 답한다.

## GET /briefing?userId=
접속 시 자동 브리핑 "오늘 볼 이상 3건". 응답 형식은 /ask와 같다. 기간은 월 단위(앞뒤 달 평균 대비)로 본다.
- 브리핑의 `bar`(`y: "excess_kwh"`) 행: `{"label": 건물명, "code": building_code, "month": "2026-05", "excess_kwh": 97605}`. 프론트가 이 행으로 후보 버튼을 만든다.
- 브리핑에는 `campus_map` 위젯 하나를 넣는다 (건물 64개 전체).

## GET /campus/series?meter=&unit=month|week|day (2026-11-21)
캠퍼스 지도 시간 막대용. LLM 없음, 서버 메모리 캐시. 기본 = 기준 미터(전기), month.
```json
{"meter": "electricity", "label": "전기", "unit": "month", "today": "2026-10-31",
 "periods": [{"start": "2026-01-01", "end": "2026-01-31"}],
 "baseline_pct": [9.2],
 "pct": {"405": [3.1]}}
```
- `pct[code][i]` = 그 기간 건물 예상 대비 % (없으면 null), `baseline_pct[i]` = 그 기간 건물 중앙값. 판정·색은 `pct − baseline` (%p, campus_map `rel` 과 같은 기준)
- 크기: month ≈ 4 KB, week ≈ 20 KB, day ≈ 140 KB (64개 건물, 10개월). `unit` 이 셋 중 아니면 400

## GET /meta
부산대 장전캠퍼스 기준 (BDG2 `site`·`sites` 없음, 미터는 전기 하나. 가스·수도가 오면 `meters`에 추가).
```json
{"today": "2026-10-31", "campus": "부산대 장전캠퍼스", "period": ["2026-01-01", "2026-10-31"],
 "meters": ["electricity"],
 "buildings": [{"building_code": "405", "name": "제2공학관(재료관)", "use": "공대",
                "sqm": 11331.0, "floors_above": 5, "floors_below": 1}],
 "data_quality": {"rows": 466944, "buildings": 64}}
```
- `building_code` = 캠퍼스 지도의 건물 번호 (pnu_buildings.building_code, 예: "102", "410-1"). 건물의 유일한 키. 과도기에는 `building_id` 에 이 번호를 담아도 프론트가 받는다.
- `floors_above`/`floors_below` = pnu_buildings.floors "지하/지상" 을 나눈 값. 없으면 null (3D 높이 기본 4층).
- 요청에 `site` 파라미터를 보내지 않는다.

## 대시보드
- `POST /dashboard` `{"userId", "name", "questions": [str]}` → `{"dashboardId"}`
- `GET /dashboard?userId=` → `[{"dashboardId", "name", "questions", "createdAt"}]`
- `DELETE /dashboard?userId=&dashboardId=` → `{"ok": true}`. `dashboardId`가 비었거나 `q#`(질문 이력 항목)로 시작하면 `400`
- 대시보드는 질문만 저장한다. 열 때 질문마다 `/ask`를 다시 불러 최신 결과를 그린다.

## IT관 디지털 트윈 (초안, 2026-11-20 — 팀 확정 전. 상세: `.kiro/specs/digital-twin/design.md`)
LLM을 부르지 않는 조회 API. 데이터는 모두 가상(`"virtual": true`)이다.
- **구현됨 (2026-11-20, B):** `GET /twin?start=YYYY-MM-DD&days=1..7` → `{"start": "2026-08-03T00:00", "hours": 168, "rooms": {room_id: [kWh × hours]}, "virtual": true, "source": "..."}`
  - 데이터: C의 `it_room_hourly` (2026-01-01 ~ 10-31, 방 176개). 대시보드 IT관 3D 보기가 `NEXT_PUBLIC_ITGWAN_DATA_URL`로 읽는 형식 A와 같다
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
 "data": [{"building": "제2공학관(재료관)", "kwh": 110186}],
 "highlight": null, "note": null}
```
- `type`: `kpi` | `bar` | `line` | `table` | `campus_map` | `floorplan`
- `size`: `sm`(1칸) | `md`(2칸) | `lg`(전체 폭). `order`: 작은 수가 먼저.
- `y`: 문자열 또는 배열 (line 여러 series, 예: `["실제", "예상"]`)
- `highlight`: line에서 강조할 x 구간 `{"from": "2026-05", "to": "2026-05", "label": "이상 구간"}` (x 값과 같은 형식의 문자열. 월 단위면 "YYYY-MM")
- `kpi`: `data` = `[{"label": "지난주 사용량", "value": 1234.5, "unit": "kWh", "delta_pct": 12.3, "sub": "작년 같은 주 대비"}]` (카드 여러 개 가능)
- `table`: `data` 행 배열, 열 순서 = `y` 배열(없으면 키 순서)
- `campus_map`: `data` = `[{"building_code", "name", "value", "kwh", "level": "normal|warn"}]`. 프론트가 3D 지도에서 `building_code` 로 건물을 찾는다 (좌표는 프론트 `campus-layout.ts` 가 가짐). `level`: `normal`(회색) / `warn`(노랑). `alert` 는 쓰지 않는다(오면 warn 으로 취급). `value` = 앞뒤 달 평균 대비 최대 증가율 %, `kwh` = 최근 월 사용량. `rel` (2026-11-21) = 그 기간 캠퍼스 기준선(건물별 예상 대비 % 의 중앙값)보다 몇 %p 더 썼나. 예상 모델이 달마다 캠퍼스 전체로 같이 틀려서(예: 9월 전기 중앙값 +21%) 판정·색·알림은 `rel` 을 쓴다(`level` 도 `rel` 기준). 위젯에 `baseline_pct` (그 기준선) 가 붙는다 `q` (선택, 브리핑의 `warn`·`alert` 행) = 그 건물을 누르면 보낼 질문(브리핑 기간 포함, 예: "제2공학관(재료관) 5월 왜 많이 썼어?"). 없으면 프론트가 `"<이름> 왜 많이 썼어?"`(지난주 기준)를 보낸다
- `floorplan` (트윈, 구현됨): `floor`, `data` = `[{"room_id", "name", "use", "x", "y", "w", "h", "value", "level"}]` (x·y·w·h = 층 안 0~1 비율, `level` = 그 달 실제 이상 판정), `highlight` = `{"room_id"}`. 방 위치 질문("어느 방이야?")에 쓴다
- 선택 규칙: 시간 흐름 = line, 항목 간 비교 = bar, 상세 수치 = table, 핵심 숫자 = kpi, 캠퍼스 전체 = campus_map

## 에러
`{"error": "메시지"}` + HTTP 4xx/5xx. 프론트는 error 필드가 있으면 토스트로 표시.
- `400` 형식 오류, `401` 키·비밀 헤더 불일치, `404` 없는 경로·없는 방, `413` 본문 32KB 초과,
  `429` 동시 실행 상한 초과(Lambda가 직접 응답, 본문 형식 다름), `500` 서버 오류(문구는 항상 "서버 오류가 발생했습니다. 잠시 뒤 다시 시도해 주세요.", 상세는 로그에만)
- 배포 CloudFront는 `/api/*`의 오류를 그대로 전달한다(예전의 403/404 → index.html 200 변환 설정은 `infra/09_api_origin.sh`가 제거)

## 현장(데이터셋) · 프로필 (2026-11-21, PR #61)
- 모든 API에 `dataset=<id>` (쿼리, POST 본문도 가능). 없으면 `pnu`. 현장 폴더 = `data/sites/<id>/` (`python -m onboard sites/<id>`가 만든다)
- `GET /datasets` → `[{"id", "name", "domain"}]`
- `GET /meta` 에 `"dataset"`, `"profile": {"id","name","domain","terms":{"site","unit","subunit","schedule","occupied",…},"meters":{key:{"label","unit"}},"checks":[…],"data_label","primary_meter"}`
  - `primary_meter` = 브리핑·기본 이상 목록·3D 색의 기준 미터(화면 단위 표시용)
- 모든 미터 단위가 같고 kWh가 아닌 현장(예: 온실 Wh/m²)은 응답의 `kWh`·`kW` 표기가 그 단위(`Wh/m²`, `Wh/m²/h`)로 바뀐다. `kWh/m²`(면적당)는 그대로
- `/twin/anomalies` 맨 앞에 "방 묶음" 항목이 올 수 있다 (2026-11-21): 마지막 온전한 주 새벽(0~5시) 평균 kW가 직전 4주의 1.3배 이상인 방들을 한 항목으로 묶는다. 추가 필드 `rooms`(그 방 id 목록, `room_id` = 대표 방), `hour`(3D를 열 시각, 새벽 = 2), `metric`="새벽 평균 kW vs 직전 4주", `value`·`baseline` = 묶음 새벽 평균 kW. 화면은 `rooms`가 있으면 모두 이상으로 칠한다
- 호실 표가 없고 도면만 있는 현장(구역 = 동): `/twin`(동 단위 시간 사용량), `/twin/anomalies`(브리핑 우선 조사 동, `metric`="예상 대비", `story`) 지원, `/twin/room`은 404
