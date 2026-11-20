# Tasks: infra-deploy

## 1. 초기 세팅 (완료, PR #1·#2 병합)
- [x] 1.1 비용 알림 50/100/150 USD (`00_budget.sh`)
  - _Requirements: 1.1_
- [x] 1.2 Bedrock 호출 확인, `.model_id` = Haiku 5.5 (`01_bedrock_check.sh`)
  - _Requirements: 2.1, 2.2_
- [x] 1.3 S3 3개, DynamoDB, Athena workgroup·DB (`02_resources.sh`)
  - _Requirements: 1.2, 1.3, 1.4, 3.1, 6.1_
- [x] 1.4 Lambda 역할과 범위 제한 정책 (`03_iam.sh`)
  - _Requirements: 5.1_
- [x] 1.5 Lambda + Function URL, 공개 호출 권한 2개 (403 수정 포함) (`04_lambda_create.sh`)
  - _Requirements: 4.1, 4.5, 5.2_
- [x] 1.6 CloudFront + OAC, 임시 페이지 (`05_frontend_infra.sh`)
  - _Requirements: 7.1, 7.3_
- [x] 1.7 백엔드·프론트 반복 배포 스크립트, `/b-deploy` 명령
  - _Requirements: 8.1, 8.2_
- [x] 1.8 Parquet 업로드 + 열 검사 + Athena 테이블 (`06_data_tables.sh`, `check_parquet.py`)
  - _Requirements: 3.1–3.5_
- [x] 1.9 정리 스크립트 (`99_cleanup.sh`, 미리보기 확인)
  - _Requirements: 9.1, 9.2_

## 2. 프로토타입(PR #3) 맞추기
- [x] 2.1 Function URL CORS에 `DELETE` 메서드와 `x-api-key` 헤더 추가 (`04_lambda_create.sh` 수정 후 재실행)
  - 확인: `OPTIONS /dashboard`에 `Access-Control-Request-Method: DELETE` → 허용 응답
  - _Requirements: 4.2, 4.3_
- [x] 2.2 `role/b-infra`에 main 병합 (PR #3 반영)
- [x] 2.3 Athena 테이블 업로드: `PYTHON=<pyarrow python> ./infra/06_data_tables.sh data/athena --replace --recreate`
  - 확인: 모두 행 수 > 0, 열 검사 통과
  - _Requirements: 3.1–3.5_
- [x] 2.3a 부산·상권 제외: `bs_*` 코드·정의·데이터 삭제, Athena `bs_*` 테이블 5개와 S3 `data/bs_*/` 삭제 (2026-11-20 확인 후 실행)
  - _Requirements: 3.1–3.5_
- [x] 2.4 옛 테이블 5개(`team2_energy`, `team2_energy_daily`, `team2_daily_model`, `team2_building_profile`, `team2_idu_status`) DROP — 삭제라 실행 전 확인
- [x] 2.4b C v2 데이터(15 site, 591개 건물, 미터 5종, PR #8)로 앱 테이블 5개 교체 (`06_data_tables.sh --replace --recreate`), 미터별 폴더(`meter=`) 지원 추가, C 옛 `team2_*` 6개 테이블·S3 삭제 (2026-11-20 확인 후)
  - 확인: 행 수 = 받은 파일, 브리핑 18.7초, 과제 질문 모두 200
- [ ] 2.4c `data/meta.json`을 C v2 버전으로 커밋 (C 담당). 배포 패키지가 이 파일을 넣으므로, 옛 버전이 main에 있으면 다음 배포 때 기준일·건물 수가 틀어짐
- [ ] 2.5 Lambda 환경변수 정리: 쓰지 않는 `AS_OF_DATE`를 빼거나 `TEAM2_TODAY`로 바꿀지 팀과 결정 (기준일 2017-12-15 vs meta.json 2017-12-18)
  - _Requirements: 2.3_
- [ ] 2.6 `infra/README.md`의 D 안내를 LangGraph 기준으로 고치기 (Strands `invocation_state` 문구 삭제), `backend/tools/dashboard.py` 미사용 tool 정리 여부 결정
- [ ] 2.7 `.gitignore`의 `data/`와 커밋된 `data/athena/` 관계 팀에 공유 (새 Parquet은 `git add -f` 필요)

## 3. 배포와 검증
- [x] 3.1 `./infra/deploy_backend.sh` — 패키지 크기 확인 (예상 약 201MB 압축 해제)
  - _Requirements: 4.6, 8.2_
- [x] 3.2 API 검증: `/health`, `/meta`, `/briefing`, `/ask` 데모 질문 3개, `/dashboard` POST·GET·DELETE — 상태코드·응답 시간 기록
  - _Requirements: 4.2, 8.3_
- [ ] 3.3 실패 시 `aws logs tail /aws/lambda/team2-api --since 10m`으로 원인·소유자 공유
  - _Requirements: 8.4_
- [x] 3.4 `./infra/deploy_frontend.sh` (Next.js `out/`) — CloudFront 주소 200, 화면에서 질문 1개 성공
  - _Requirements: 7.2_
- [ ] 3.5 팀 공유: API 주소, 프론트 주소, 기준일, 검증 결과

## 4. 보안
- [ ] 4.1 `TEAM2_API_KEY` 적용 여부 결정. 적용 시 Lambda 환경변수 + 프론트 빌드 값 함께 (2.1 선행)
  - _Requirements: 4.4_
- [ ] 4.2 Langfuse 키를 쓸 경우 Lambda 환경변수로만 넣기 (git 금지)
- [ ] 4.3 AWS CLI를 root 대신 IAM 사용자/Identity Center로 전환, root MFA (B가 콘솔에서)
  - _Requirements: 5.3_

## 5. 데모 직전
- [ ] 5.1 `.model_id`를 Sonnet 5.5로 바꾸고 `./infra/04_lambda_create.sh` 재실행
  - _Requirements: 2.2, 2.3_
- [ ] 5.2 데모 질문 반복 실행, 응답 시간·throttling 확인

## 6. 종료 후
- [ ] 6.1 `./infra/99_cleanup.sh` 미리보기 → 팀 확인 → `--delete`
  - _Requirements: 9.1, 9.2_
