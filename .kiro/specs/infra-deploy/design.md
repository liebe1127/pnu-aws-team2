# Design: infra-deploy

## 구조
```
브라우저 ── HTTPS ──▶ CloudFront (E1IF5VH6Q6VR2N, OAC) ──▶ S3 team2-frontend-<계정> (Next.js out/)
   │
   └─ fetch(NEXT_PUBLIC_API_URL) ──▶ Lambda Function URL (auth NONE, CORS, 선택: x-api-key)
                                        │
                                        ▼
                              Lambda team2-api (Python 3.12, 1024MB, 90s)
                              handler.handler → backend.handler.lambda_handler
                                ├─ LangGraph agent ──▶ Bedrock (MODEL_ID, Converse API)
                                ├─ db.AthenaEngine ──▶ Athena wg team2-wg / DB team2 ──▶ S3 team2-data-<계정>/data/<표>/
                                │                                      └─ 결과 ▶ S3 team2-athena-results-<계정> (7일)
                                └─ store.DynamoStore ──▶ DynamoDB team2-dashboards
```
계정 929751801721, 리전 ap-northeast-2.

## 리소스
| 리소스 | 이름 | 만드는 스크립트 | 설정 |
|---|---|---|---|
| Budget | `team2-hackathon` | `00_budget.sh` | 200 USD/월, 실제 50·100·150 알림, IncludeCredit=false |
| S3 | `team2-data-<계정>` | `02_resources.sh` | 비공개. `data/<표>/` Parquet, `deploy/backend.zip` |
| S3 | `team2-athena-results-<계정>` | `02_resources.sh` | 비공개, 7일 만료 |
| S3 | `team2-frontend-<계정>` | `02_resources.sh` | 비공개, CloudFront만 읽기 |
| DynamoDB | `team2-dashboards` | `02_resources.sh` | on-demand, PK userId / SK dashboardId |
| Athena | wg `team2-wg`, DB `team2` | `02_resources.sh` | 결과 위치 고정, 쿼리당 1GB |
| Athena 테이블 | `infra/athena/*.sql` (5개) | `06_data_tables.sh` | Parquet 외부 테이블 |
| IAM | `team2-lambda-role` | `03_iam.sh` | `lambda-policy.json` (팀 리소스로 범위 제한) |
| Lambda | `team2-api` + Function URL | `04_lambda_create.sh` | 로그 그룹 3일, 공개 URL 권한 2개 |
| CloudFront | `E1IF5VH6Q6VR2N` | `05_frontend_infra.sh` | PriceClass_200, 403/404 → index.html |

## Athena 테이블 (main 기준, PR #3)
BDG2 Bull 캠퍼스 5개: `buildings`, `energy_daily`, `energy_hourly`, `load_shape`, `model_coefs`
(부산·상권 `bs_*` 5개는 2026-11-20 범위에서 제외 → 코드·정의·데이터 삭제)
- 데이터는 `data/athena/<표>/part-0.parquet`(약 20MB, git에 포함). 다시 만들 때: `python data_prep/export_athena.py`
- 처음 만든 `team2_energy` 등 5개 테이블은 더 이상 쓰지 않는다(빈 테이블, 정리 대상).

## Lambda 환경변수
| 변수 | 값 | 넣는 곳 | 쓰는 곳 |
|---|---|---|---|
| `MODEL_ID` | `.model_id` (현재 `global.anthropic.claude-haiku-5-5`) | `04_lambda_create.sh` | `config.BEDROCK_MODEL_ID` |
| `ATHENA_DB` / `ATHENA_WG` | `team2` / `team2-wg` | 〃 | `config.ATHENA_DB` / `ATHENA_WORKGROUP` |
| `DDB_TABLE` | `team2-dashboards` | 〃 | `config.DDB_TABLE` |
| `DATA_BUCKET` | `team2-data-<계정>` | 〃 | (현재 코드에서 안 씀) |
| `AS_OF_DATE` | `2017-12-15` | 〃 | **안 씀**. 기준일은 `backend/meta/meta.json`의 today(2017-12-18), 덮어쓰려면 `TEAM2_TODAY` |
| `TEAM2_API_KEY` | (미설정) | 설정 시 추가 | 있으면 `x-api-key` 검사 |
| `LANGFUSE_PUBLIC_KEY` / `SECRET_KEY` | (미설정) | 설정 시 추가 | 있으면 트레이스 전송 |
Lambda에서는 `LLM_PROVIDER=bedrock`, `QUERY_ENGINE=athena`, `TEAM2_STORE=dynamodb`가 기본값이라 따로 넣지 않는다.

## 배포 패키지 (`deploy_backend.sh`)
```
.build/backend/
├── handler.py               # from backend.handler import lambda_handler as handler
├── backend/                 # backend/ 폴더 통째로 (상대 import)
│   └── meta/meta.json
└── <requirements.txt 의존성>  # manylinux2014_x86_64, cp312, binary only
```
- 의존성: langgraph, langchain-core, langchain-aws, pandas, numpy, langfuse
- 크기(2026-11-20 측정): 압축 해제 약 201MB / zip 61MB. 한도 250MB까지 여유 약 49MB → 의존성 추가 시 확인 필수
- 한도를 넘으면: 컨테이너 이미지 Lambda(ECR)로 전환 (v2 기획의 안)

## CORS
Function URL CORS가 브라우저 preflight를 처리한다. api-contract v2 기준 필요 값:
`AllowOrigins ["*"]`, `AllowMethods ["GET","POST","DELETE"]`, `AllowHeaders ["content-type","x-api-key"]`, `MaxAge 3600`.
현재 배포값은 GET·POST / content-type뿐이라 `DELETE /dashboard`와 `x-api-key`가 브라우저에서 막힌다 → tasks 2.1.

## 결정과 이유
- **Function URL 하나 (API Gateway 없음):** endpoint가 적고 해커톤용이라 설정·비용이 가장 적다.
- **zip을 S3 경유로 업로드:** 직접 업로드 50MB 한도를 피한다.
- **공개 URL 권한 2개:** 2025-10 이후 새 Function URL은 `lambda:InvokeFunction`도 필요. `InvokedViaFunctionUrl` 조건으로 URL 호출에만 허용.
- **Athena 열 검사(`check_parquet.py`):** 타입 불일치는 Athena에서 쿼리 시점에야 터지므로 업로드 전에 막는다. pyarrow가 있는 Python 필요(`PYTHON=` 지정).
- **CloudFront OAC:** 버킷을 공개하지 않고 CloudFront만 읽게 한다.

## 위험
| 위험 | 대응 |
|---|---|
| 실제 Athena·Bedrock·DynamoDB에서 프로토타입이 아직 안 돌아 봄 | 배포 직후 데모 질문으로 `/ask`·`/briefing` 검증 (tasks 3) |
| `/briefing`이 Athena 쿼리 약 11번 → 응답 지연 | 응답 시간 기록, 60초 넘으면 쿼리 병렬화·캐시를 D에 요청 |
| Athena 대기 루프에 자체 timeout 없음 | Lambda 90초 timeout이 상한. 지연 시 로그 확인 |
| 패키지 250MB 근접 | 배포 때마다 크기 출력 확인 |
| CLI가 root 계정으로 로그인됨 | IAM 사용자/Identity Center로 전환, root MFA |
