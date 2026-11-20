---
inclusion: always
---

# Tech

## Stack
- 리전: ap-northeast-2 (서울). 모든 리소스 이름은 `team2-` prefix
- Backend: Python 3.12, AWS Lambda (Function URL 1개), Strands Agents
- LLM: Amazon Bedrock Claude. 개발 중에는 저렴한 모델, 데모 직전에만 상위 모델
- Data: S3 Parquet + Athena (분석), DynamoDB (대시보드 저장)
- Frontend: React + Chart.js, S3 + CloudFront로 배포

## 규칙
- Athena 쿼리는 SELECT만, LIMIT 강제
- tool 반환값은 집계된 값만 짧게 (토큰 비용)
- agent loop 최대 5회, Lambda timeout 60초 이상
- Access Key·비밀값은 코드에 넣지 않는다. `.env` 사용, `.gitignore`에 포함
- 만들지 않는 것: Knowledge Bases(OpenSearch Serverless), EC2, RDS, NAT Gateway

## 배포
- AWS 리소스 생성과 AWS CLI 실행, Lambda 배포는 B만 한다.
- 다른 사람은 배포 스크립트를 실행하지 않는다. 배포가 필요하면 B에게 요청한다.
