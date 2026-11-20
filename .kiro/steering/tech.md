---
inclusion: always
---

# Tech

## Stack
- 리전: ap-northeast-2 (서울). 모든 리소스 이름은 `team2-` prefix
- Backend: Python 3.12, AWS Lambda (Function URL 1개), LangGraph (understand → tools/sql → layout → compose)
- LLM: Amazon Bedrock Claude. 개발 중에는 저렴한 모델, 데모 직전에만 상위 모델
- Data: S3 Parquet + Athena (분석), DynamoDB (대시보드 저장)
- Frontend: Next.js 정적 export(out/) + Recharts(shadcn/ui 차트), S3 + CloudFront로 배포. API 주소 = NEXT_PUBLIC_API_URL
- 관측: Langfuse Cloud (LANGFUSE_PUBLIC_KEY/SECRET_KEY 있을 때만)
- 로컬 개발: DuckDB(Parquet) + Claude CLI(`LLM_PROVIDER=claude_cli`), `python -m backend.server`. Lambda에서는 Athena·Bedrock·DynamoDB 자동 선택
- 속도(2026-11-20): 고정 도구(분석·트윈)는 Lambda 패키지에 넣은 정적 Parquet을 DuckDB로 조회하고 결과를 메모리 캐시한다. LLM이 쓴 자유 SQL(sql 도구)은 Athena로 실행한다. 데이터를 바꾸면 백엔드를 다시 배포해야 반영된다

## 규칙
- Athena 쿼리는 SELECT만, LIMIT 강제
- tool 반환값은 집계된 값만 짧게 (토큰 비용)
- agent loop 최대 5회, Lambda timeout 60초 이상
- Access Key·비밀값은 코드에 넣지 않는다. `.env` 사용, `.gitignore`에 포함
- 만들지 않는 것: Knowledge Bases(OpenSearch Serverless), EC2, RDS, NAT Gateway

## 응답 속도 (나중에 최적화하기 쉽게 지금부터 지킨다)
- 단계별 소요 시간을 `trace`에 계속 남긴다. 최적화 전에 먼저 실제 질문으로 측정한다.
- LLM 호출은 understand → compose 순서로 순차 실행된다. 호출 수를 늘리는 변경(새 LLM 단계 추가 등)은 팀에 먼저 공유한다.
- 데모 핵심 질문(예: "IT관 전력 이상 강의실 보여줘")은 `rule_understand`로 먼저 매칭되게 만든다. LLM은 매칭 실패 시에만 쓴다.
- 3D 카메라 이동용 `focus`는 도구 결과에서 만들고, LLM 답변 생성과 분리한다. 응답 형식은 `focus`를 먼저 보낼 수 있게 유지한다.
- 첫 화면 GET(`/meta`, `/briefing`, `/twin/anomalies`, `/twin` 주별)은 배포 때 미리 계산해 Lambda에 포함한다(`infra/precompute.py`, PR #30). 새 GET이 데이터에 따라 바뀌지 않는다면 같은 방식으로 추가한다. 브리핑에서 바로 누르는 `/ask`(우선 조사 후보 `<건물> 왜 많이 썼어?`, 브리핑 추천 질문)도 같은 배포에서 미리 답해 두고 문장이 정확히 같을 때만 쓴다. 그 밖의 `/ask`와 `/twin/room`은 실시간이므로 위 규칙으로 줄인다.
- understand용 모델과 compose용 모델을 환경변수로 따로 지정할 수 있게 한다. 분류는 작은 모델, 최종 답변만 큰 모델.
- compose 입력(도구 결과)은 집계된 값만 짧게. 사람이 읽기 쉬운 답변을 요구하더라도 출력 길이는 `MAX_POINTS` 안에서 유지한다.
- 응답 스트리밍은 B가 Lambda Function URL 설정으로 검토한다. 지금은 비스트리밍 형식(`api-contract.md`)을 유지한다.

## 배포
- AWS 리소스 생성과 AWS CLI 실행, Lambda 배포는 B만 한다.
- 다른 사람은 배포 스크립트를 실행하지 않는다. 배포가 필요하면 B에게 요청한다.
