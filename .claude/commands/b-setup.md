---
description: B(인프라와 배포) 초기 세팅을 처음부터 끝까지 실행하고 검증한다
argument-hint: <비용 알림 받을 이메일>
---

너는 B(인프라와 배포)의 초기 세팅을 맡았다. `infra/README.md`의 순서대로 아래 단계를 하나씩 실행한다.
각 단계마다 **실행 → 완료 기준 확인 → 다음 단계**. 완료 기준을 못 맞추면 원인을 고치고 그 단계를 다시 한다.
같은 단계에서 3번 실패하면 멈추고, 에러 원문과 원인 추정을 보고한다.

비용 알림 이메일: $ARGUMENTS (비어 있으면 1단계 전에 사용자에게 묻는다)

## 0. 준비
- `git status`로 작업 트리 확인. `role/b-infra` 브랜치가 없으면 만들고 이동한다.
- `.gitignore`에 `.build/`, `.env`가 없으면 추가한다.
- `chmod +x infra/*.sh`
- `aws sts get-caller-identity` 와 `aws configure get region`.
  - 완료 기준: 계정 ID가 나오고, 리전이 ap-northeast-2가 아니어도 스크립트가 강제하므로 진행. 로그인 에러면 멈추고 `aws login` 또는 `aws configure`를 사용자에게 요청.

## 1. 비용 알림
- `./infra/00_budget.sh <이메일>`
- 완료 기준: `OK: 예산 알림 생성`. 이미 있다는 에러(DuplicateRecord)면 성공으로 본다.
- AccessDenied면 건너뛰고 "운영진 계정이 Budgets를 막음, 콘솔 Billing에서 수동 확인 필요"로 기록.

## 2. Bedrock 모델 확인
- `./infra/01_bedrock_check.sh` 로 목록을 본다.
- 개발용으로는 목록 중 Sonnet 계열(없으면 Haiku 계열) profile id를 고른다. `apac.` 으로 시작하는 것을 우선한다.
- `./infra/01_bedrock_check.sh <id>`
- 완료 기준: 인사 문장이 출력되고 `infra/.model_id` 가 생김.
- AccessDeniedException / 모델 접근 없음 → 다른 id로 1회 재시도, 그래도 안 되면 멈추고 보고 (운영진 문의 필요).

## 3. 기본 리소스
- `./infra/02_resources.sh`
- 완료 기준: S3 3개, DynamoDB, Athena workgroup, `OK: Athena DB team2` 출력.
- 확인: `aws s3 ls | grep team2`, `aws dynamodb describe-table --table-name team2-dashboards --query Table.TableStatus`

## 4. IAM
- `./infra/03_iam.sh`
- 완료 기준: `OK: 권한 연결 완료`, `aws iam list-role-policies --role-name team2-lambda-role` 에 `team2-lambda-access`.

## 5. Lambda + Function URL
- `./infra/04_lambda_create.sh`
- 완료 기준 (3개 모두):
  1. `curl -s "$(cat infra/.function_url)health"` → `{"ok": true}`
  2. `curl -s -X POST "$(cat infra/.function_url)ask" -H 'content-type: application/json' -d '{"question":"테스트","userId":"u1"}'` → `(mock)` 이 들어간 JSON, `widgets[0].type` = bar
  3. `curl -s -X POST "$(cat infra/.function_url)dashboard" -H 'content-type: application/json' -d '{"userId":"u1","name":"테스트","questions":["q"],"widgets":[]}'` → `dashboardId`,
     이어서 `curl -s "$(cat infra/.function_url)dashboard?userId=u1"` 에 방금 저장한 항목
- 403 Forbidden이면: `aws lambda get-policy --function-name team2-api` 를 확인하고 보고. 임의로 권한을 넓히지 않는다.
- 500이면: `aws logs tail /aws/lambda/team2-api --since 5m` 로 traceback을 읽고 `backend/handler.py` 또는 `backend/tools/dashboard.py`를 고친 뒤 `./infra/deploy_backend.sh`.

## 6. CloudFront
- `./infra/05_frontend_infra.sh`
- 완료 기준: `infra/.cloudfront_url` 생성. 5~10분 뒤 `curl -s "$(cat infra/.cloudfront_url)"` 에 "team2 배포 확인용 페이지".
  기다리는 동안 7단계를 먼저 하고 마지막에 다시 확인한다.

## 7. 배포 스크립트 점검
- `./infra/deploy_backend.sh` 를 한 번 실행해 같은 코드가 재배포되는지 확인. 완료 기준: `OK: team2-api 배포 완료` 후 5단계 curl 1·2 다시 통과.
- `deploy_frontend.sh` 는 `frontend/package.json` 이 생긴 뒤에만 실행한다. 지금 없으면 건너뛴다.

## 8. 마무리
- commit: `infra: initial AWS setup (budget, s3, ddb, athena, iam, lambda, cloudfront)` 후 push.
- 아래 형식으로 최종 보고 (팀 채팅에 그대로 붙여넣을 수 있게):

```
[B 인프라 세팅 완료 HH:MM]
- API (A·D): <function url>   /ask, /dashboard, /health
- 프론트 주소: <cloudfront url>
- 모델 (D): <model id>
- 데이터 업로드 위치 (C): s3://team2-data-<계정ID>/data/<테이블명>/
- A: 코드에서 import.meta.env.VITE_API_URL 로 API 주소 사용
- D: backend/agent.py 에 ask(question, user_id) -> {answer, widgets, trace}, 의존성은 backend/requirements.txt
- 막힌 것: <없음 또는 목록>
```
