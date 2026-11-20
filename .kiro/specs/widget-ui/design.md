# Design: widget-ui

## 스택
- Next.js 15 (App Router) **정적 export** (`next.config.mjs`: `output: 'export'`, `trailingSlash: true`, 이미지 최적화 끔)
- React 19, TypeScript strict, Recharts 3 (shadcn/ui `chart.tsx` 래퍼) + Tailwind CSS 4 (preflight 없이 theme·utilities만, A안 `globals.css`와 공존)
- 패키지 매니저 pnpm (`pnpm-lock.yaml`), 스크립트 `dev`(3000번), `build`(→ `out/`)
- 별도 상태 관리·라우터·CSS 프레임워크 없음. 한 페이지(`/`)에 전부 있음

## 파일 구조
```
frontend/
├── next.config.mjs, package.json, pnpm-lock.yaml, tsconfig.json (@/* → src/*)
└── src/
    ├── app/
    │   ├── layout.tsx       # <html lang="ko">, 제목 "캠퍼스 에너지 AI 대시보드"
    │   ├── page.tsx         # 화면 전체: 상단바, 답변 목록, 오른쪽 패널, 입력창, 토스트
    │   └── globals.css      # 어두운 테마, 4칸 그리드, 반응형(1000px·700px)
    ├── components/
    │   ├── AnswerBlock.tsx  # 질문 1개 = 블록 1개 (답변·위젯·고정 제안·칩·trace)
    │   └── Widget.tsx       # WidgetSpec → kpi / bar / line / table / campus_map
    ├── lib/
    │   ├── api.ts           # fetch 래퍼 + endpoint 함수 6개, MOCK 분기
    │   └── types.ts         # api-contract v2 타입
    └── mock/data.ts         # 백엔드 없이 개발할 때 쓰는 응답
```

## 화면 구성
```
┌ 상단바: 제목 · 기준일 · site · 건물 수 · 미터 · [MOCK] ·········· 사용자 [u1▾] ┐
├──────────────────────────────────────────────┬───────────────────────────┤
│ 답변 목록 (main)                             │ 오른쪽 패널 (side, 340px) │
│ ┌ 블록: 오늘 볼 이상 (브리핑) ─────────────┐ │ 내 대시보드               │
│ │ 질문 · [태그]                            │ │ [이름____] [현재 질문 저장]│
│ │ 답변 문장                                │ │ 1. 이번에 물은 질문 …     │
│ │ ┌kpi (lg)──────────────────────────────┐ │ │ · 저장된 대시보드 [삭제]  │
│ │ ├campus_map┬bar──────────┐             │ │ │                           │
│ │ 고정 제안 · 후속 질문 칩                 │ │ 데이터 통합 현황          │
│ │ ▸ AI가 한 일 · 단계 N개 · 총 초          │ │ 기간 / 행 수 / 결측 …     │
│ └──────────────────────────────────────────┘ │                           │
│ (질문할 때마다 블록이 아래에 쌓임)           │                           │
├──────────────────────────────────────────────┴───────────────────────────┤
│ 입력창: "에너지 데이터에 대해 물어보세요"                       [질문]   │
└──────────────────────────────────────────────────────────────────────────┘
```
1000px 이하: 오른쪽 패널이 아래로, 모든 위젯 전체 폭.

## 데이터 흐름 (`page.tsx`)
| 상태 | 뜻 |
|---|---|
| `userId` | u1·u2·u3 중 선택, `localStorage['team2.userId']`에 저장 |
| `entries` | 화면에 쌓인 블록 목록 (브리핑 + 질문들) |
| `history` | 최근 6개 대화 (`/ask`의 `history`로 보냄) |
| `sessionQs` | 이번에 물은 질문 (저장 대상, 중복 제외) |
| `dashboards` | 저장된 대시보드 목록 |
| `busy` / `stage` | 대기 중 여부, 단계 문구 번호(1.8초마다 다음 단계) |

- 사용자 바꿈 → 블록·대화·질문 초기화, 대시보드 목록 새로고침, 브리핑 호출
- 대시보드 열기 → 화면 비우고 저장된 질문을 **순서대로** `/ask` (질문 수 × 5~18초)
- 질문 칩·지도 핀 클릭 → 같은 `runAsk` 경로

## API 연결 (`lib/api.ts`)
| 함수 | 요청 | 비고 |
|---|---|---|
| `getMeta()` | `GET /meta` | 상단바·데이터 현황 |
| `getBriefing(userId)` | `GET /briefing?userId=` | 첫 블록 |
| `ask(q, userId, history)` | `POST /ask` | history 최근 6개 |
| `listDashboards(userId)` | `GET /dashboard?userId=` | |
| `saveDashboard(userId, name, questions)` | `POST /dashboard` | 질문만 저장 |
| `deleteDashboard(userId, id)` | `DELETE /dashboard?userId=&dashboardId=` | Function URL CORS에 DELETE 허용됨(2026-11-20) |
- 공통: `Content-Type: application/json`. 응답에 `error`가 있으면 `ApiError`로 던지고 토스트. API 키 헤더는 보내지 않는다(2026-11-20 보안 수정)
- 환경변수(빌드 시 박힘): `NEXT_PUBLIC_API_URL`(배포 = `https://<cloudfront>/api/`), `NEXT_PUBLIC_MOCK`
- 차트 키·색은 `<style>`에 들어가므로 `chart.tsx`가 키는 `[A-Za-z0-9_-]`만, 색은 CSS 색 표기 문자만 남긴다

## 위젯 그리기 (`Widget.tsx`)
| type | 그리는 법 | WidgetSpec에서 쓰는 값 |
|---|---|---|
| `kpi` | 카드 여러 개, 큰 숫자 + 단위 + ▲/▼ 증감 | `data[].label, value, unit, delta_pct, sub` |
| `bar` | Recharts 막대, series 2개 이상이면 범례 | `x`, `y`(문자열·배열), `unit` |
| `line` | Recharts 선, 2번째 series 점선, `highlight`는 `ReferenceArea` 음영+라벨 | `x`, `y`, `unit`, `highlight` |
| `table` | HTML 표, 숫자 오른쪽 정렬, 알려진 열은 한국어 머리글 | `y`(열 순서), `data` |
| `campus_map` | SVG 16:9, 격자 배경, 핀 색 = level, 클릭 → 원인 질문 | `data[].name, x_pct, y_pct, value, level, meter, ask` |
- 숫자 표시: 1000 이상은 천 단위 쉼표 정수, 10 미만은 소수 2자리
- 색: series `#3fb8c9 #8a96a3 #e0a43b #4fb477 #b98ad6`, level normal `#4fb477` / warn `#e0a43b` / alert `#e5534b`
- 핀이 80개를 넘으면 작은 점 + alert 상위 8개만 이름 (지금 캠퍼스는 63개라 모두 이름 표시)

## 백엔드와 맞춰야 할 이름 (2026-11-20 확인, A 수정 대상)
| 항목 | 백엔드가 보내는 값 | 화면 라벨 목록 | 결과 |
|---|---|---|---|
| intent | ranking, trend, compare_period, anomalies, explain, similar, clusters, saving, campus, overview, sql, chat, briefing | briefing, ranking, timeseries, anomaly, compare, similar, saving, sql, clarify | trend·anomalies·explain·compare_period·clusters·campus·overview·chat이 영어 그대로 보임 |
| data_quality 키 | rows, buildings, missing_raw, missing_filled, outliers_spike, outliers_zero_run | rows, buildings, missing_filled, outliers_flagged | missing_raw·outliers_spike·outliers_zero_run이 영어 그대로 보임 |
| Dashboard.createdAt | 숫자(epoch 초) | `string` 타입 | 화면에 안 써서 지금은 문제 없음 |

## 결정과 이유
- **정적 export:** 서버 없이 S3 + CloudFront로 배포 (B 인프라와 맞음). 대신 서버 컴포넌트·API route는 못 씀
- **대시보드에 위젯 대신 질문 저장:** 열 때마다 최신 데이터로 다시 실행. 대신 여는 데 시간이 걸림
- **한 페이지:** 데모 흐름(브리핑 → 질문 → 저장 → 다시 열기)이 한 화면에서 끝남
- **mock 모드:** 백엔드가 늦어도 화면 개발 가능 (structure.md 개발 순서)
