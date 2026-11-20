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

## 배포
- AWS 리소스 생성과 AWS CLI 실행, Lambda 배포는 B만 한다.
- 다른 사람은 배포 스크립트를 실행하지 않는다. 배포가 필요하면 B에게 요청한다.
