# Requirements: infra-deploy (B 인프라와 배포)

## Introduction
2팀 에너지 AI Agent 대시보드를 AWS 서울 리전(ap-northeast-2)에 올리고, 팀원(A·C·D)이 만든 코드와 데이터를
B가 반복 가능하게 배포하기 위한 인프라 요구사항이다. 기준 문서는 `.kiro/steering/`(tech, api-contract, data-schema)이며,
2026-11-20 main에 병합된 프로토타입(PR #3: LangGraph + Next.js + Athena 테이블)을 반영한다.
범위는 대회 과제 02의 1~6번(BDG2 캠퍼스)이 중심이고, 부산대 정문 상권(`bs_*`)은 별도 탭의 2층으로 유지한다(2026-11-20 결정).

공통 제약
- 모든 리소스는 ap-northeast-2, 이름은 `team2-` prefix
- 리소스 생성·AWS CLI 실행·배포는 B만 하고, `infra/` 스크립트로만 한다 (재현 가능)
- 만들지 않는 것: Knowledge Bases(OpenSearch Serverless), EC2, RDS, NAT Gateway
- Access Key·비밀값은 코드·git에 넣지 않는다

## Requirement 1: 비용 보호
**User Story:** 팀으로서, 크레딧 200달러를 넘기지 않도록 비용이 늘면 바로 알고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL 실제 사용액이 50 / 100 / 150 USD를 넘을 때 B의 이메일로 알림을 보낸다 (크레딧 상쇄 전 금액 기준).
2. THE SYSTEM SHALL Athena 쿼리 1회 스캔량을 1GB로 제한한다.
3. THE SYSTEM SHALL Athena 쿼리 결과를 7일 뒤 자동 삭제하고, Lambda 로그를 3일만 보관한다.
4. THE SYSTEM SHALL 상시 과금 리소스 없이 사용량 기반 과금만 쓴다 (DynamoDB on-demand, Lambda, Athena).

## Requirement 2: LLM 접근
**User Story:** D(에이전트)로서, Lambda에서 Bedrock Claude를 바로 호출하고 싶다.

#### Acceptance Criteria
1. WHEN B가 모델 id를 확인하면 THE SYSTEM SHALL 실제 호출 성공 후에만 `infra/.model_id`에 저장한다.
2. THE SYSTEM SHALL 개발 중에는 저렴한 모델(Haiku 계열)을, 데모 직전에는 상위 모델(Sonnet 계열)을 쓴다.
3. WHEN `.model_id`가 바뀌면 THE SYSTEM SHALL Lambda 환경변수 `MODEL_ID`를 갱신한다.

## Requirement 3: 분석 데이터 저장과 조회
**User Story:** C(데이터)와 D(에이전트)로서, 전처리한 Parquet를 Athena로 SQL 조회하고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL Parquet를 `s3://team2-data-<계정>/data/<테이블명>/`에 두고, 같은 이름의 Athena 테이블을 DB `team2`에 만든다.
2. THE SYSTEM SHALL 테이블 정의를 `infra/athena/<테이블명>.sql` 파일로 관리한다.
3. WHEN 업로드할 Parquet의 열 이름·타입이 정의와 다르면 THE SYSTEM SHALL 업로드를 중단하고 불일치 내용을 보여 준다.
4. IF S3에 로컬에 없는 옛 파일이 남아 있으면 THEN THE SYSTEM SHALL 행 중복을 막기 위해 멈추고, `--replace`일 때만 맞춘다.
5. WHEN 업로드가 끝나면 THE SYSTEM SHALL 테이블별 행 수를 출력해 확인할 수 있게 한다.
6. THE SYSTEM SHALL Lambda가 SELECT만 실행하도록 하고(앱 코드의 guard), 권한은 팀 workgroup·DB로 제한한다.

## Requirement 4: 백엔드 API
**User Story:** A(화면)로서, Function URL 하나로 api-contract의 모든 endpoint를 브라우저에서 부르고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL Lambda `team2-api`(Python 3.12, 진입점 `handler.handler`)와 Function URL 하나를 제공한다.
2. THE SYSTEM SHALL api-contract v2의 endpoint를 제공한다: `POST /ask`, `GET /briefing`, `GET /meta`, `POST·GET·DELETE /dashboard`, `GET /health`.
3. THE SYSTEM SHALL 브라우저 CORS를 허용한다: 메서드 GET·POST·DELETE, 헤더 `content-type`·`x-api-key`.
4. WHERE `TEAM2_API_KEY`가 설정되면 THE SYSTEM SHALL `x-api-key` 헤더가 맞지 않는 요청을 401로 거절한다 (`/health` 제외).
5. THE SYSTEM SHALL timeout 60초 이상(현재 90초), 메모리 1024MB로 실행한다.
6. THE SYSTEM SHALL 배포 패키지를 Lambda 한도(압축 해제 250MB) 안으로 유지한다.

## Requirement 5: 최소 권한
**User Story:** 팀으로서, Lambda가 우리 리소스 밖을 건드리지 못하게 하고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL Lambda 역할에 Bedrock 호출, 팀 Athena workgroup, `team2` Glue DB·테이블, 팀 S3 버킷 2개, `team2-dashboards` 테이블 권한만 준다.
2. THE SYSTEM SHALL 공개 Function URL 호출 권한(`InvokeFunctionUrl`, `InvokeFunction`)을 URL을 통한 호출로만 제한한다.
3. IF IAM 권한을 넓혀야 하면 THEN B는 실행 전에 이유를 팀에 공유한다.

## Requirement 6: 대시보드 저장
**User Story:** 사용자로서, 질문 조합을 저장하고 다음에 다시 열고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL DynamoDB `team2-dashboards`(PK userId, SK dashboardId)에 대시보드를 저장한다.
2. THE SYSTEM SHALL 같은 테이블에 질문 이력을 SK `q#<ts>`로 저장할 수 있게 한다 (고정 제안용).

## Requirement 7: 프론트 배포
**User Story:** A로서, 빌드한 화면을 HTTPS 주소 하나로 공개하고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL 비공개 S3 버킷 + CloudFront(OAC)로 정적 파일을 서비스한다.
2. WHEN 프론트를 배포하면 THE SYSTEM SHALL `NEXT_PUBLIC_API_URL`에 Function URL을 넣어 빌드하고, 업로드 후 캐시를 무효화한다.
3. THE SYSTEM SHALL 없는 경로(403/404)를 `index.html`로 돌려준다.

## Requirement 8: 반복 배포와 검증
**User Story:** B로서, 코드가 바뀔 때마다 같은 방법으로 배포하고 바로 확인하고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL 모든 생성 스크립트를 여러 번 실행해도 안전하게(idempotent) 만든다.
2. WHEN 백엔드를 배포하면 THE SYSTEM SHALL Linux x86_64·Python 3.12용 의존성을 설치해 S3 경유로 업로드한다.
3. WHEN 배포가 끝나면 B는 `/health`, `/ask`(데모 질문), `/dashboard`를 호출해 상태코드·응답 시간을 기록한다.
4. IF 500이거나 60초를 넘기면 THEN B는 CloudWatch 로그로 원인과 소유자를 찾아 공유한다.

## Requirement 9: 정리
**User Story:** 팀으로서, 해커톤이 끝나면 과금 리소스를 남기지 않고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL 기본 실행 시 지울 목록만 보여 준다.
2. WHEN `--delete`와 확인 문구 `team2 삭제`를 입력하면 THE SYSTEM SHALL 생성 역순으로 모든 team2 리소스를 지운다.
