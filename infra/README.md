# infra (B 전용)

AWS 리소스 생성·배포는 B만 실행한다. 모든 스크립트는 저장소 루트에서 `./infra/<파일>` 로 실행.
리전 ap-northeast-2, 리소스 이름은 `team2-` prefix. 여러 번 실행해도 안전하게 짜여 있다.

## 처음 한 번 (순서대로)
| 순서 | 명령 | 결과 |
|---|---|---|
| 0 | `aws sts get-caller-identity` | 계정 확인 |
| 1 | `./infra/00_budget.sh 이메일` | 50/100/150달러 알림 |
| 2 | `./infra/01_bedrock_check.sh` → `./infra/01_bedrock_check.sh <id>` | Claude 호출 성공, `.model_id` 저장 |
| 3 | `./infra/02_resources.sh` | S3 3개, DynamoDB, Athena workgroup·DB |
| 4 | `./infra/03_iam.sh` | `team2-lambda-role` |
| 5 | `./infra/04_lambda_create.sh` | Lambda + Function URL, `.function_url` 저장 |
| 6 | `./infra/05_frontend_infra.sh` | CloudFront, `.cloudfront_url` 저장 |
| 7 | `./infra/06_data_tables.sh` | Athena 테이블 5개 (빈 상태, D가 스키마 확인용) |
| 8 | `./infra/07_guardrail.sh` → `03_iam.sh` → `04_lambda_create.sh` | Bedrock Guardrail `team2-guardrail` + Lambda 권한·환경변수(`GUARDRAIL_ID`, `GUARDRAIL_VERSION`) |

## C의 데이터 올리기
C가 `<폴더>/<테이블명>/*.parquet` 형태로 넘기면 B가 실행한다.
- `./infra/06_data_tables.sh <폴더>`: 열 검사 → S3 업로드 → 테이블 생성 → 행 수 출력
- 재전처리로 파일이 바뀌었으면 `--replace` (S3의 옛 파일 삭제), 열이 바뀌었으면 `--recreate`
- 열 정의는 `infra/athena/<테이블>.sql`. `data-schema.md`가 바뀌면 같이 고친다
- 열 검사(`check_parquet.py`)는 pyarrow가 있어야 한다: `PYTHON=<pyarrow 있는 python> ./infra/06_data_tables.sh <폴더>`
- C에게 전달: 실수 열은 float64, `cluster_id`는 int64, 날짜는 date, 시간은
  `to_parquet(..., coerce_timestamps="ms", allow_truncated_timestamps=True)` 로 저장

## 가드레일
- Lambda 동시 실행 상한 5 (`04_lambda_create.sh`, 바꾸려면 `RESERVED_CONCURRENCY=10 ./infra/04_lambda_create.sh`). 넘치면 429
- Bedrock Guardrail (STANDARD, 한국어 지원): 입력 프롬프트 공격·유해 내용 차단, 출력 유해 내용 차단·이메일/전화번호 가림
- 규칙을 바꾸면 `./infra/07_guardrail.sh` → 새 버전 번호 → `./infra/04_lambda_create.sh`
- 주의: `04_lambda_create.sh`는 Lambda 환경변수를 통째로 다시 씀. 콘솔에서 따로 넣은 값(`TEAM2_API_KEY` 등)은 스크립트에 추가해야 유지됨

## 반복 배포
- 백엔드: `./infra/deploy_backend.sh`
- 프론트: `./infra/deploy_frontend.sh` (Vite면 그대로, CRA면 `build` 인자)
- 모델·환경변수 변경: `.model_id` 수정 후 `./infra/04_lambda_create.sh` 다시 실행
- 로그: `aws logs tail /aws/lambda/team2-api --follow`

## 팀에 공유할 것
- A: `.function_url`, 코드에서 `import.meta.env.VITE_API_URL` 사용
- C: Parquet는 `s3://team2-data-<계정ID>/data/<테이블명>/` 아래
- D: `.model_id`, Lambda 환경변수 `MODEL_ID`·`ATHENA_DB`·`ATHENA_WG`·`AS_OF_DATE`.
  `backend/agent.py` 에 `ask(question, user_id) -> {"answer","widgets","trace"}` 구현.
  의존성은 `backend/requirements.txt` (boto3는 Lambda에 기본 포함이라 넣지 않기)
- D: 대시보드 tool은 `backend/tools/dashboard.py` 의 `save_dashboard`, `list_dashboards`, `open_dashboard`.
  `agent(question, invocation_state={"user_id", "question", "widgets": []})` 로 부르고, 응답 widgets는 그 리스트

## 끝나고 정리
- `./infra/99_cleanup.sh`: 지울 목록만 출력
- `./infra/99_cleanup.sh --delete`: 실제 삭제 (`team2 삭제` 입력 필요, 되돌릴 수 없음). CloudFront 때문에 15분쯤 걸린다
