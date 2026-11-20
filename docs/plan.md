# 2팀 기획 v2 — 캠퍼스 + 부산대 정문 상권 에너지 AI Agent 대시보드

> 상태 (2026-11-20 12:40)
> - 브랜치 `prototype/full` (로컬 커밋, push 안 함)
> - 1층 캠퍼스(BDG2 Bull 교육 건물 63개, 시간 단위): 기능 1~6 동작. 실제 AI(Claude CLI)로 연속 질문 6개 + 화면 E2E 통과
> - 2층 부산대 정문 상권(장전동, 2026 실데이터): 상가 2,764곳 지도·업종·지번별 구성, 부산대역 학기/방학 유동인구(-20%) 동작
> - 막힌 것: 건물에너지(월별 전기·가스) = 공공데이터포털 API 키 필요 → 사용자 로그인 대기. 키가 오면 `data_prep/fetch_energy.py --probe` → 수집 → `busan.py` 재실행 → `district_energy` 도구 활성
> - 배포 안 함: AWS 자격 증명 없음. Bedrock 모델 ID·Langfuse 키는 환경변수 이름만 준비
> - 팀 원격 PR #1(B 인프라 세팅)과 구조 맞추기 필요 (Strands→LangGraph, Athena→DuckDB 기본)
> - 실행: `uv venv && uv pip install -r pyproject.toml` → `python data_prep/build.py && python data_prep/busan.py` →
>   `LLM_PROVIDER=claude_cli python -m backend.server` + `cd frontend && pnpm dev`

## 1. 목표 (대회 과제 02)
자연어 질문 → 에이전트가 BDG2 데이터를 조회·분석 → 맞는 위젯을 자동 배치 → 이상 징후와 원인 후보를 근거 숫자와 함께 설명.
심사: AI 활용도 30 · 문제 해결력 25 · 완성도 20 · 창의성 15 · 발표 10 (7분 피칭 + 3분 Q&A).

## 2. 기술 스택 (v1에서 바뀐 것 굵게)
| 층 | 기술 |
|---|---|
| 프론트 | **Next.js (React) 정적 export** + Chart.js, S3 + CloudFront |
| 에이전트 | **LangGraph** + langchain-aws (Bedrock Claude, Converse API) |
| 관측 | **Langfuse Cloud** (트레이스 + 정답지 데이터셋 평가) |
| 백엔드 | Lambda Python 3.12 **컨테이너 이미지**, Function URL |
| 데이터 | S3 Parquet + Athena, DynamoDB(대시보드·질문 이력) |
| 전처리 | 로컬 pandas + scikit-learn |
- 리전 ap-northeast-2, 리소스 prefix `team2-`. 안 만드는 것: Knowledge Bases, EC2, RDS, NAT.

## 3. 데이터: 가상 캠퍼스 = BDG2 site 하나
실측 (metadata.csv): Education 건물 617개 / site별
| site | 교육 건물 | 미터 | 비고 |
|---|---|---|---|
| **Bull (추천)** | 63 (강의 40, 실험 19) | 전기 63 · 증기 54 · 냉수 55 | 난방(증기)·냉방(냉수)이 따로 계량 → 원인 설명이 가장 풍부. US/Central |
| Fox (대안) | 63 (강의 29, 실험 27) | 전기 63 · 냉수 54 · 온수 37 | 준공연도 40개 있음. US/Mountain |
| Rat | 111 | 전기만 | 원인 설명 빈약 |
- 좌표는 site 하나에 한 점뿐 → 캠퍼스 맵 핀 위치는 가상 배치(발표에서 밝힘).
- 단위 확인 필수 (미터·site별 단위 다를 수 있음) — 전처리 1단계.
- 기준일 "오늘"은 데이터를 보고 이상이 뚜렷한 주가 "지난주"가 되게 고른다 (v1: 2017-12-15 가정).
- 2016·2017 두 해 → "작년 같은 주 대비" 비교 지원.

## 4. 기능과 완료 기준
| # | 기능 | 완료 기준 | v2 보완 |
|---|---|---|---|
| 1 | 데이터 통합 | 에너지·기상·건물 → 표준 long 표(building·time·meter·value), Athena 조회 성공 | 표준 형식 고정 → 다른 데이터는 변환기만 추가. 통합 결과 화면(건물 수·기간·결측 처리) |
| 2 | 자연어 질의 | 정답지 질문 20~30개 중 시연 질문 100%, 전체 80%+ 정답 | 자주 쓰는 질문은 고정 도구, 나머지만 자유 SQL. 모호하면 기준을 정하고 답에 1줄 명시 |
| 3 | 위젯 자동 생성 | 질문 하나에 KPI + 추이 + 비교 위젯이 알맞게 배치 | WidgetSpec에 `kpi` 타입, `size`·`order` 추가 |
| 4 | 이상 탐지·원인 | 이상 구간 + 원인 후보 + 근거 숫자 | 회귀 = 난방도·냉방도(V자) + 휴일 + 주말. 원인 3분류: 기온 / 기본 부하 상승(야간 켜짐) / 특정 시간대 집중 + 어느 미터(전기·증기·냉수)인지 |
| 5 | 패턴 분류·유사 건물 | 이름 붙는 묶음 + 묶음 내 면적당 순위 | 특징 = 평일 24시간 곡선 모양 + 주말/평일 비율 + 기온 민감도 + 기본 부하 비율 |
| 6 | 맞춤 대시보드 | 사용자별 저장 → 새로고침 후 다시 열면 최신 결과 | 질문을 저장하고 열 때 재실행. 같은 류 질문 3회 → "고정할까요?" 제안 |

### 새 아이디어 (채택)
- **먼저 말 거는 대시보드**: 접속 시 "오늘 볼 이상 3건" 자동 브리핑 (4·3·6 조합).
- **실데이터 절감 제안**: "기본 부하를 같은 묶음 평균까지 낮추면 월 ○kWh · 약 ○만 원" (가상 설비 데이터 없이).
- **원화 환산**: kWh × 교육용 전기요금 단가(단가는 확인 후 상수로).
- 과제 4 사이드(맵·평면도·가상 IDU·제어 시뮬): 필수 아님. 결과물이 좋아지면 넣고 아니면 뺀다. 맵 핀 색이 1순위.

## 5. 에이전트 그래프 (LangGraph)
```
질문(+최근 대화 N턴)
  → classify: 조회 / 이상 / 비교 / 절감 / 저장 / 모호
  → 분기별 도구 노드 (고정 도구 우선, 필요 시 run_query)
  → plan_widgets: WidgetSpec 목록(구조화 출력, data는 결과 id 참조)
  → compose_answer: 한국어 짧게, 숫자는 도구 결과만
  → {answer, widgets, trace}
```
- 고정 도구: top_buildings, timeseries, compare_period(작년 대비 포함), detect_anomaly, find_similar, estimate_saving, get_schema, run_query(SELECT·LIMIT·스캔 한도).
- 대화 기억: 프론트가 최근 N턴을 함께 전송 (서버 체크포인터 없음).
- 반복 최대 5회.

## 6. 품질·안전
- 정답지: 질문 + 기대 결과값 20~30개 → Langfuse 데이터셋. 프롬프트 바꿀 때마다 재실행.
- 시연: 녹화 영상(SQL·trace·응답 시간 노출) + Q&A용 라이브 질문 1개.
- 비용·보안: Function URL에 고정 키 헤더 + Lambda 동시 실행 한도, Athena 작업 그룹 스캔 한도, Budgets 50/100/150.
- 응답 대기: 우선 단계 표시. 여유 있으면 Lambda Web Adapter 스트리밍.

## 7. 데모 흐름 (7분, 안)
1. 접속 → 자동 브리핑 "오늘 볼 이상 3건"
2. "○○관 지난주 왜 많이 썼어?" → KPI + 추이(예상 vs 실제) + 원인 문장(증기/냉수/기본 부하)
3. "비슷한 건물이랑 비교해 줘" → 묶음 내 순위 막대
4. "줄이면 얼마 아껴?" → 절감 kWh·원
5. 대시보드 저장 → 새로고침 → 최신 결과로 다시 열림
6. trace·LangGraph 그래프·Langfuse 화면으로 "AI가 실제로 한 일" 증명

## 7-1. 팀 문서와 어긋난 곳 (갱신 필요)
- `.kiro/steering/tech.md`: Strands → LangGraph, Next.js, Langfuse, 컨테이너 Lambda
- `.kiro/steering/structure.md`: 역할 A~D 분담 → 한 사람이 전체 프로토타입 (팀 합의 필요)
- `.kiro/steering/api-contract.md`: WidgetSpec `kpi`·`size`·`order`, 요청에 최근 대화
- `.kiro/steering/data-schema.md`: 회귀 변수(난방도·냉방도), 패턴 특징

## 8. 열린 결정
1. site: Bull(추천) vs Fox
2. 팀 문서(.kiro/steering) 갱신을 지금 할지 — 팀원 공유 파일
3. 배포 도구: AWS CLI 스크립트 vs SAM (추천: SAM, 컨테이너 Lambda + Function URL을 한 파일로)
