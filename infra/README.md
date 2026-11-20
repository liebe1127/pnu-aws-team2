# infra (B 전용)

AWS 리소스 생성·배포는 B만 실행한다. 모든 스크립트는 저장소 루트에서 `./infra/<파일>` 로 실행.
리전 ap-northeast-2, 리소스 이름은 `team2-` prefix. 여러 번 실행해도 안전하게 짜여 있다.

## 처음 한 번 (순서대로)
| 순서 | 명령 | 결과 |
|---|---|---|
| 0 | `aws sts get-caller-identity` | 계정 확인 |
| 1 | `./infra/00_budget.sh 이메일` | 실제 10/25/50/100/150달러, 예측 25/100달러 알림 (이미 있으면 빠진 알림만 추가) |
| 2 | `./infra/01_bedrock_check.sh` → `./infra/01_bedrock_check.sh <id>` | Claude 호출 성공, `.model_id` 저장 |
| 3 | `./infra/02_resources.sh` | S3 3개, DynamoDB(PITR, TTL 속성 `ttl`), Athena workgroup·DB |
| 4 | `./infra/03_iam.sh` | `team2-lambda-role`. Bedrock 권한은 `.model_id` 모델 하나로 한정 |
| 5 | `./infra/04_lambda_create.sh` | Lambda + Function URL, `.function_url` 저장 |
| 6 | `./infra/05_frontend_infra.sh` → `./infra/08_cloudfront_index.sh` | CloudFront(보안 헤더), `.cloudfront_url` 저장. 08 = 폴더 경로 → index.html |
| 7 | `./infra/06_data_tables.sh` | Athena 테이블 5개 (빈 상태, D가 스키마 확인용) |
| 8 | `./infra/07_guardrail.sh` → `03_iam.sh` → `04_lambda_create.sh` | Bedrock Guardrail `team2-guardrail` + Lambda 권한·환경변수(`GUARDRAIL_ID`, `GUARDRAIL_VERSION`) |
| 9 | 아래 "API 보호" 순서 | CloudFront `/api/*` + 비밀 헤더, 직접 호출 차단 |

## API 보호 (CloudFront `/api/*` + 비밀 헤더, 2026-11-20)
화면은 `https://<cloudfront>/api/...` 로 같은 출처 호출하고, CloudFront가 Lambda로 보낼 때 `x-origin-verify: <비밀>` 헤더를 붙인다.
Lambda는 `TEAM2_ORIGIN_SECRET`이 있으면 이 헤더가 맞지 않는 요청을 401로 거절한다(`/health` 제외). 비밀값은 SSM SecureString
`/team2/api-origin-secret`(09가 생성)에만 있고 git·화면에 남기지 않는다. 검사 켜기/끄기는 `infra/.origin_verify`(`on`/`off`, 비밀 아님).

다운타임 없이 적용하는 순서 (모두 B):

| 단계 | 명령 | 이 시점 상태 |
|---|---|---|
| 0 백업 | 아래 백업 블록 | 변화 없음 |
| 1 backend 배포 | `./infra/deploy_backend.sh` | `/api` 접두사 처리, 413·history 제한 등. 비밀값이 없어 검사는 꺼짐. 기존 화면 정상 |
| 2 IAM·DynamoDB | `./infra/03_iam.sh` → `./infra/02_resources.sh` | Bedrock 권한 축소, PITR·TTL. `/ask` 1회로 AccessDenied 없는지 확인 |
| 3 CloudFront | `./infra/09_api_origin.sh` (5~10분 대기) | `/api/*` 경로, 보안 헤더, 403/404 → index.html 설정 제거. 화면은 아직 Function URL 직접 호출 |
| 4 frontend | `./infra/deploy_frontend.sh` | 화면이 `.api_url`(같은 출처 `/api/`)로 호출 |
| 5 대기 | invalidation 반영 후 열린 탭 새로고침 | 예전 JS를 가진 탭이 없게 함 |
| 6 차단 켜기 | `echo on > infra/.origin_verify && ./infra/04_lambda_create.sh` | 직접 호출 401, CORS는 CloudFront 주소만 |

```bash
# 0. 백업 (repo 밖, 600 권한. Langfuse 등 비밀이 들어 있을 수 있음)
umask 077
aws lambda get-function-configuration --function-name team2-api --query Environment > ~/team2-env-backup.json
aws cloudfront get-distribution-config --id "$(cat infra/.cloudfront_id)" > ~/team2-cf-before.json
ACC=$(aws sts get-caller-identity --query Account --output text)
aws s3 cp "s3://team2-data-$ACC/deploy/backend.zip" "s3://team2-data-$ACC/deploy/backend.prev.zip"
```

확인:
```bash
CF=$(cat infra/.cloudfront_url); FN=$(cat infra/.function_url)
curl -s -o /dev/null -w '%{http_code}\n' "$CF/api/health"               # 200
curl -s -o /dev/null -w '%{http_code}\n' "$CF/api/없는경로"              # 404 (JSON. HTML 200이면 09의 오류 페이지 제거가 안 된 것)
curl -sI "$CF/" | grep -i -E 'strict-transport|x-content-type|x-frame|referrer'   # 보안 헤더 4개
# 단계 6 후
curl -s -w ' %{http_code}\n' "${FN}meta"                                 # 401
curl -s -o /dev/null -w '%{http_code}\n' "${FN}health"                   # 200 (의도된 예외)
curl -s -o /dev/null -w '%{http_code}\n' "$CF/api/meta"                  # 200
aws lambda get-function-configuration --function-name team2-api --query 'keys(Environment.Variables)'  # 백업과 같은 키 + TEAM2_ORIGIN_SECRET
```

롤백 (위에서부터 빠른 순서):
1. 차단만 끄기(수 초): `echo off > infra/.origin_verify && ./infra/04_lambda_create.sh`
   - 환경변수를 백업 그대로: `aws lambda update-function-configuration --function-name team2-api --environment file://$HOME/team2-env-backup.json`
2. 화면을 Function URL 직접 호출로(차단을 먼저 끈 뒤): `rm infra/.api_url && ./infra/deploy_frontend.sh`
3. backend 코드: `aws lambda update-function-code --function-name team2-api --s3-bucket team2-data-$ACC --s3-key deploy/backend.prev.zip`
4. CloudFront(보통 불필요): `~/team2-cf-before.json`의 `DistributionConfig`로 `update-distribution`
5. 오류 페이지만 되살리기: `KEEP_ERROR_PAGES=1`은 "지우지 않기"만 한다. 되살리려면 4번

주의:
- CloudFront 403/404 → `/index.html` 200 설정(CustomErrorResponses)은 배포 전체에 적용되어 `/api/*`의 JSON 404(없는 경로, `/twin/room` 없는 방)도 HTML 200으로 바꾼다.
  09는 기본 동작에 `team2-index-rewrite` 함수(08)가 붙어 있을 때만 이 설정을 지운다. 지운 뒤 화면에 없는 경로(예: `/foo/`)는 S3 403(XML)으로 보인다(화면 경로는 `/`, `/dashboard/`, `/itgwan/` 뿐)
- 보안 헤더는 AWS 관리형 SecurityHeadersPolicy(HSTS 1년, nosniff, X-Frame-Options SAMEORIGIN, Referrer-Policy strict-origin-when-cross-origin). CSP는 넣지 않았다
- CORS를 CloudFront 주소로 좁힌 뒤에는 로컬 프론트(localhost)에서 배포 API를 직접 부를 수 없다. 로컬 백엔드(`python -m backend.server`)를 쓴다
- `.origin_verify`가 없는 컴퓨터에서 04를 실행하면 검사가 꺼진다(출력에 "직접 호출 차단: 끔"). `on` 상태를 유지하려면 그 파일을 같이 둔다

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
- `04_lambda_create.sh`는 Lambda 기존 환경변수에 스크립트 값만 덮어 합친다(`lambda_env_merge.py`). 콘솔에서 넣은 값(Langfuse 키, `TEAM2_TODAY` 등)은 유지되고, 출력에는 키 이름만 나온다. 이 컴퓨터에 `.model_id` 등이 없으면 Lambda의 기존 값을 유지한다
- 로그 보관 3일은 04를 실행할 때마다 적용된다(예전에는 함수를 처음 만들 때만)
- Bedrock 권한(`lambda-policy.json`의 `__BEDROCK_RESOURCES__`)은 03이 `.model_id`로 채운다: 추론 프로필 ARN + `get-inference-profile`이 알려 주는 foundation-model ARN(리전 `*`와 리전 없는 형식). 모델을 바꾸면 03을 다시 실행한다. ARN 형식 중 global 프로필의 리전 없는 형식은 미확인이라 03 뒤 `/ask` 1회로 확인
- 질문 이력(DynamoDB `q#` 항목)은 `ttl` 속성으로 30일 뒤 자동 삭제(`TEAM2_QUESTION_TTL_DAYS`). 대시보드 API로는 `q#` 항목을 지울 수 없다(400)
- 요청 본문 32KB 초과는 413. `history`는 user/assistant만, 최근 6개, 각 300자로 자른다. 500 응답은 일반 문구만(상세는 CloudWatch 로그)
- 자유 SQL(Athena)은 30초가 지나면 `StopQueryExecution`으로 멈춘다(`ATHENA_TIMEOUT_S`)

## 반복 배포
- 백엔드: `./infra/deploy_backend.sh`
- 프론트: `./infra/deploy_frontend.sh` (`.api_url`이 있으면 그 주소, 없으면 `.function_url`을 빌드에 넣음)
- 모델·환경변수 변경: `.model_id` 수정 후 `./infra/04_lambda_create.sh` 다시 실행
- 로그: `aws logs tail /aws/lambda/team2-api --follow`

## 팀에 공유할 것
- A: API 주소는 빌드 때 `NEXT_PUBLIC_API_URL`(배포 = `.api_url`, 예: `https://<cloudfront>/api/`). API 키를 화면 코드에 넣지 않는다(`NEXT_PUBLIC_API_KEY` 제거됨)
- C: Parquet는 `s3://team2-data-<계정ID>/data/<테이블명>/` 아래
- D: `.model_id`, Lambda 환경변수 `MODEL_ID`·`ATHENA_DB`·`ATHENA_WG`·`AS_OF_DATE`.
  `backend/agent.py` 에 `ask(question, user_id) -> {"answer","widgets","trace"}` 구현.
  의존성은 `backend/requirements.txt` (boto3는 Lambda에 기본 포함이라 넣지 않기)
- D: 대시보드 tool은 `backend/tools/dashboard.py` 의 `save_dashboard`, `list_dashboards`, `open_dashboard`.
  `agent(question, invocation_state={"user_id", "question", "widgets": []})` 로 부르고, 응답 widgets는 그 리스트

## 끝나고 정리
- `./infra/99_cleanup.sh`: 지울 목록만 출력
- `./infra/99_cleanup.sh --delete`: 실제 삭제 (`team2 삭제` 입력 필요, 되돌릴 수 없음). CloudFront 때문에 15분쯤 걸린다.
  CloudFront Function `team2-index-rewrite`, Bedrock Guardrail, SSM 비밀 파라미터도 지운다
- Budget(비용 알림)은 기본으로 남긴다. 그달 청구가 마감된 뒤 `./infra/99_cleanup.sh --delete --with-budget`

## 남은 과제 (이번 보안 수정 범위 밖)
- `userId` 위조: 클라이언트가 보낸 값이라 남의 대시보드 조회·삭제가 가능하다. Cognito 등으로 서버가 사용자를 정해야 한다(api-contract 변경, A·B)
- CloudFront 경유 남용(정상 경로 반복 호출): WAF 속도 제한(us-east-1, `/api/ask` 범위). 데모장 IP 공유 때문에 데모 전에는 넣지 않음
- Lambda URL `AuthType AWS_IAM` + CloudFront OAC: 직접 호출을 함수 실행 전에 막는다(지금은 401까지 수 ms 실행, 동시성 5를 잠깐 씀). POST 본문 SHA-256 헤더 때문에 `api.ts` 변경 필요
- 의존성 버전 고정(`backend/requirements.txt`가 대부분 `>=`)
- root 자격 증명·MFA 확인, git 이력 전체 비밀값 검사
