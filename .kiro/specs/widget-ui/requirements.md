# Requirements: widget-ui (A 화면과 데모)

## Introduction
캠퍼스 시설관리자가 자연어로 질문하면 에이전트 응답(`answer`, `widgets`, `trace`)을 받아
위젯을 자동 배치해 보여 주는 웹 화면이다. 범위는 대회 과제 02의 1~6번(BDG2 캠퍼스)이며,
부산·상권 기능과 층 평면도(floorplan)는 2026-11-20 결정으로 제외한다.

기준 문서: `.kiro/steering/api-contract.md`(v2), `product.md`, `tech.md`.
현재 코드: `frontend/` (2026-11-20 PR #3으로 main에 들어온 Next.js 프로토타입).

각 기준 옆 상태 표시
- ✅ 코드에 있음 · ⚠️ 코드에 있지만 백엔드와 어긋남 · ⬜ 아직 없음
- 실제 화면 확인 여부는 `tasks.md`에 따로 적는다 (2026-11-20 기준 배포·빌드 확인 전)

## Requirement 1: 질문 입력과 답변 (과제 2)
**User Story:** 관리자로서, SQL 없이 문장으로 묻고 바로 답을 보고 싶다.

#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 화면 아래 입력창에서 질문을 받아 `POST /ask`로 보낸다.
2. ✅ WHEN 응답이 오면 THE SYSTEM SHALL 질문, 답변 문장, 위젯, 후속 질문 칩을 하나의 블록으로 쌓아 보여 준다.
3. ✅ THE SYSTEM SHALL 최근 대화 최대 6개를 `history`로 함께 보내 후속 질문("왜?", "비교해 줘")이 이어지게 한다.
4. ✅ WHILE 응답을 기다리는 동안 THE SYSTEM SHALL 단계 문구(질문 분석 → 데이터 조회 → 위젯 배치 → 답변 작성)를 보여 주고 입력을 막는다.
5. ✅ WHEN 후속 질문 칩을 누르면 THE SYSTEM SHALL 그 문장으로 바로 질문한다.
6. ⚠️ THE SYSTEM SHALL 응답 `intent`를 한국어 태그로 보여 준다. (백엔드 intent 이름과 라벨 목록이 일부 다름 → tasks 2.1)

## Requirement 2: 위젯 자동 배치 (과제 3)
**User Story:** 관리자로서, 질문 성격에 맞는 차트가 알아서 배치되길 원한다.

#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL WidgetSpec `type`별로 그린다: `kpi`(숫자 카드), `bar`, `line`, `table`, `campus_map`.
2. ✅ THE SYSTEM SHALL `order` 오름차순으로 놓고, `size`(sm=1칸, md=2칸, lg=전체 폭)로 4칸 그리드 폭을 정한다.
3. ✅ THE SYSTEM SHALL `y`가 배열이면 여러 series로 그린다 (line 두 번째 series는 점선, 예: 실제 vs 예상).
4. ✅ WHERE `highlight`가 있으면 THE SYSTEM SHALL line 차트의 그 x 구간을 빨간 음영과 라벨로 표시한다.
5. ✅ THE SYSTEM SHALL `kpi`의 `delta_pct`를 ▲/▼와 색으로, `unit`·`sub`를 함께 보여 준다.
6. ✅ THE SYSTEM SHALL `table` 열 순서를 `y` 배열로 정하고, 알려진 열 이름은 한국어 머리글로 바꾼다.
7. ✅ IF `data`가 비었거나 모르는 type이면 THEN THE SYSTEM SHALL "데이터 없음" / "지원하지 않는 위젯"을 보여 주고 화면은 깨지지 않는다.
8. ✅ THE SYSTEM SHALL `note`가 있으면 위젯 아래에 보여 준다.

## Requirement 3: 이상 징후·원인, 캠퍼스 지도 (과제 4)
**User Story:** 관리자로서, 어느 건물이 이상한지 한눈에 보고 바로 원인을 묻고 싶다.

#### Acceptance Criteria
1. ✅ WHEN 화면을 열거나 사용자를 바꾸면 THE SYSTEM SHALL `GET /briefing`으로 "오늘 볼 이상" 브리핑을 첫 블록으로 보여 준다.
2. ✅ THE SYSTEM SHALL `campus_map`에서 건물 핀을 `level`(normal/warn/alert) 색으로 그리고, alert는 바깥 링으로 강조한다.
3. ✅ WHEN 핀을 누르면 THE SYSTEM SHALL 그 건물의 원인 질문("<건물> 지난주 왜 많이 썼어?" 또는 `ask` 값)을 보낸다.
4. ✅ THE SYSTEM SHALL 핀에 마우스를 올리면 건물·값·미터를 보여 준다.
5. ✅ THE SYSTEM SHALL 지도 핀 위치가 가상 배치임을 발표에서 밝힐 수 있게 한다 (BDG2 좌표가 site 하나뿐).

## Requirement 4: 유사 건물 비교·패턴 (과제 5)
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 유사 건물·패턴 묶음 응답을 일반 위젯(bar/line/table)으로 그린다. 별도 화면은 두지 않는다.

## Requirement 5: 맞춤형 대시보드 (과제 6)
**User Story:** 관리자로서, 자주 보는 질문 묶음을 저장하고 다음에 최신 데이터로 다시 보고 싶다.

#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 이번 화면에서 물은 질문 목록을 오른쪽 패널에 보여 주고, 이름을 붙여 `POST /dashboard`로 저장한다.
2. ✅ THE SYSTEM SHALL 저장된 대시보드 목록을 `GET /dashboard`로 보여 준다.
3. ✅ WHEN 대시보드를 열면 THE SYSTEM SHALL 저장된 질문을 순서대로 `/ask`에 다시 보내 최신 결과로 그린다 (위젯은 저장하지 않음).
4. ✅ THE SYSTEM SHALL `DELETE /dashboard`로 대시보드를 지운다.
5. ✅ WHEN 응답에 `pin_suggestion`이 있으면 THE SYSTEM SHALL "대시보드에 고정할까요?"와 고정 버튼을 보여 준다.
6. ✅ THE SYSTEM SHALL 데모용 사용자 u1·u2·u3를 고르게 하고, 마지막 선택을 브라우저에 기억한다 (로그인 없음).

## Requirement 6: 데이터 통합 현황 (과제 1)
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL `GET /meta`로 기준일·site·건물 수·미터를 상단에 보여 준다.
2. ⚠️ THE SYSTEM SHALL 오른쪽 패널에 기간과 데이터 품질 숫자를 한국어 이름으로 보여 준다. (백엔드 키 일부에 한국어 이름 없음 → tasks 2.2)

## Requirement 7: 신뢰와 투명성 (차별점 "보이는 agent")
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL "AI가 한 일"을 접힌 영역으로 보여 준다: 단계·도구·소요 ms·총 시간.
2. ✅ THE SYSTEM SHALL `trace.input`이 SQL이면 코드 블록으로 그대로 보여 준다.

## Requirement 8: 오류 처리와 연결
#### Acceptance Criteria
1. ✅ IF 응답에 `error`가 있거나 HTTP 오류·연결 실패면 THEN THE SYSTEM SHALL 토스트로 5초 동안 메시지를 보여 준다.
2. ✅ THE SYSTEM SHALL API 주소를 빌드 시 `NEXT_PUBLIC_API_URL`로 받는다 (없으면 로컬 `http://127.0.0.1:8000`).
3. ~~WHERE `NEXT_PUBLIC_API_KEY`가 있으면 THE SYSTEM SHALL 모든 요청에 `x-api-key` 헤더를 붙인다.~~ (2026-11-20 보안 수정으로 삭제: 빌드 값은 공개 JS에 그대로 보여 비밀이 될 수 없다. 배포 API 보호는 CloudFront `/api/*` 비밀 헤더가 한다)
4. ✅ WHERE `NEXT_PUBLIC_MOCK=1`이면 THE SYSTEM SHALL 백엔드 없이 mock 응답으로 동작하고 상단에 MOCK을 표시한다.

## Requirement 9: 배포와 화면 크기
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL Next.js 정적 export(`out/`)로 빌드되어 S3 + CloudFront에서 서비스된다 (B가 `deploy_frontend.sh`로 배포).
2. ✅ WHEN 화면 폭이 1000px 이하면 THE SYSTEM SHALL 오른쪽 패널을 아래로 내리고 위젯을 전체 폭으로 바꾼다.
3. ⬜ THE SYSTEM SHALL 데모 녹화 해상도(예: 1920×1080)에서 한 질문의 위젯이 스크롤 없이 대부분 보인다. (확인 필요)
