---
description: 백엔드(또는 프론트)를 재배포하고 동작을 검증한다
argument-hint: backend | frontend | all
---

대상: $ARGUMENTS (비어 있으면 backend)

1. `git pull` 로 main의 최신 코드를 받는다. 충돌이 나면 멈추고 보고한다.
2. backend 대상이면:
   - `python3 -m py_compile backend/*.py backend/tools/*.py` 로 문법 확인. 실패하면 어느 파일(소유자 누구)인지 보고하고 멈춘다. 남의 파일은 고치지 않는다.
   - `./infra/deploy_backend.sh`
   - 검증: `/health`, `POST /ask` (아래 질문 2개). 응답 시간을 `curl -w '%{time_total}'` 로 함께 기록한다.
     - "지난주 전기 사용량이 가장 많은 건물 5개 보여줘"
     - "테스트"
   - 500이거나 60초를 넘기면 `aws logs tail /aws/lambda/team2-api --since 10m` 을 읽고 원인과 소유자를 보고한다.
3. frontend 대상이면: `frontend/package.json` 확인 후 `./infra/deploy_frontend.sh` (Vite가 아니면 빌드 폴더 인자 확인). `curl -s -o /dev/null -w '%{http_code}' "$(cat infra/.cloudfront_url)"` 가 200인지 확인.
4. 결과를 한 줄씩 보고: 배포 시각, 각 질문 상태코드·응답시간, 이상 여부.
