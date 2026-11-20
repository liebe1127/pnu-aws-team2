# Requirements: digital-twin (IT관 가상 디지털 트윈)

## Introduction
부산대 IT관 하나를 3D로 보여 주고, 층·방을 누르면 시간대별 사용량과 수업 일정, 설비 상태를 자세히 보여 주는 화면이다.
과제 4 사이드(7 층 평면도, 8 제어 추천)를 확장한 것이며, 과제 02의 1~6번 다음 우선순위다.

데이터 원칙
- **방별 데이터는 모두 가상이다.** IT관 실제 시간표와 층별 도면으로 방 구성·사용 일정을 만들고,
  방별 사용량은 BDG2 대체 건물의 실제 시간 단위 전기 사용량을 나눠 만든다 (방별 합계 = 건물 실제 사용량).
- 대체 건물: BDG2 `Moose_education_Marina` (강의동 약 6,000㎡, C의 `build_virtual.py`에서 이미 사용)
- 화면과 답변에서 "가상 데이터"임을 항상 밝힌다. 상권(장전동) 기능과는 별개다.
- 시간표에서 과목명·교수명 등 개인 정보는 쓰지 않는다 (방·요일·시각만).

결정 필요 (기본값 = B 추천)
- D1. 시간표를 BDG2 기간 날짜에 맞춘다 → **기본값: 2017-2학기(2017-09-01 ~ 2017-12-22)에 맞추고 화면에 "가상 학기 2017-2" 표시**
- D2. 도면 범위 → **기본값: 전 층으로 확장 (C의 기존 3층 평면도는 도면 기준으로 교체)**

## Requirement 1: 3D 첫 화면
**User Story:** 시설관리자로서, IT관 전체 상태를 한눈에 보고 문제 있는 층·방을 바로 찾고 싶다.

#### Acceptance Criteria
1. WHEN 사용자가 트윈 화면을 열면 THE SYSTEM SHALL IT관을 층별로 쌓은 3D 모델로 보여 준다.
2. THE SYSTEM SHALL 방을 상태 색(정상·주의·이상·미사용)으로 칠한다. 상태는 기준 날짜·시각의 방 사용량과 평소 값, 수업 여부로 정한다.
3. THE SYSTEM SHALL 마우스·터치로 회전, 확대, 이동할 수 있게 한다.
4. THE SYSTEM SHALL "가상 데이터" 표시와 기준 날짜·시각을 화면에 항상 띄운다.
5. IF 3D를 그릴 수 없는 환경이면(WebGL 미지원) THEN THE SYSTEM SHALL 층별 2D 평면도로 대신 보여 준다.

## Requirement 2: 층·방 선택
#### Acceptance Criteria
1. WHEN 사용자가 층을 누르면 THE SYSTEM SHALL 그 층만 펼친 평면도로 전환한다.
2. WHEN 사용자가 방을 누르면 THE SYSTEM SHALL 방 상세 패널을 연다.
3. THE SYSTEM SHALL 방 위에 마우스를 올리면 방 번호·용도·지금 사용량을 보여 준다.

## Requirement 3: 방 상세 (시간대별)
**User Story:** 시설관리자로서, 이 방이 언제 얼마나 썼고 그때 수업이 있었는지 보고 싶다.

#### Acceptance Criteria
1. THE SYSTEM SHALL 선택한 날짜의 24시간 사용량(kWh)을 평소 값(같은 요일 최근 4주 평균)과 함께 선 차트로 보여 준다.
2. THE SYSTEM SHALL 수업 시간을 차트 위에 음영으로 겹쳐 "수업 없는데 사용"을 구분해 보여 준다.
3. THE SYSTEM SHALL 하루 합계, 평소 대비 %, 수업 외 사용량(kWh)을 숫자 카드로 보여 준다.
4. THE SYSTEM SHALL 시간별 IDU 상태(전원, 설정 온도, 실내 온도)를 보여 준다.
5. WHEN 사용자가 "이 방 왜 그래?"를 누르면 THE SYSTEM SHALL 기존 질문창에 그 방 질문을 보내 에이전트 답변을 받는다.
6. THE SYSTEM SHALL 방 상세 API 응답을 2초 안에 돌려준다 (LLM 호출 없음).

## Requirement 4: 시간 재생
#### Acceptance Criteria
1. THE SYSTEM SHALL 시간 슬라이더(0~23시)로 기준 시각을 바꾸면 모든 방 색을 그 시각 기준으로 다시 칠한다.
2. THE SYSTEM SHALL 재생 버튼으로 하루를 자동으로 넘겨 보여 준다.
3. THE SYSTEM SHALL 슬라이더 이동에 추가 API 호출을 하지 않는다 (하루치 상태를 한 번에 받음).

## Requirement 5: 에이전트 연결
#### Acceptance Criteria
1. WHEN 사용자가 "IT관 3층 어디가 이상해?", "303호 왜 켜져 있어?"처럼 물으면 THE SYSTEM SHALL 트윈 데이터로 답하고 `floorplan` 위젯을 띄운다.
2. THE SYSTEM SHALL 원인 설명에 근거 숫자(수업 외 사용량, 평소 대비 %, IDU 설정)를 함께 쓴다. 숫자는 도구 코드가 계산한다.
3. WHERE 제어 시뮬레이션을 넣으면 THE SYSTEM SHALL "이 방 냉방 끄면" 같은 질문에 예상 절감 kWh만 계산하고 실제 제어는 하지 않는다. (2차)

## Requirement 6: 데이터
#### Acceptance Criteria
1. THE SYSTEM SHALL 층별 도면을 방 단위 도형(사각형 또는 꼭짓점 목록), 용도, 면적, IDU 번호로 관리한다.
2. THE SYSTEM SHALL 시간표를 방×요일×시각 사용 일정으로 바꿔 날짜(D1)에 맞춘다.
3. THE SYSTEM SHALL 방별 시간 사용량의 합이 대체 건물의 실제 시간 사용량과 같게 만든다.
4. THE SYSTEM SHALL 이상 시나리오(수업 없는 방 사용) 1~2개를 실제 이상 시각에 맞춰 넣는다.
5. THE SYSTEM SHALL 트윈 테이블을 다른 테이블처럼 S3 Parquet + Athena로 서비스한다 (B 업로드).

## Requirement 7: 배포·성능
#### Acceptance Criteria
1. THE SYSTEM SHALL 3D 화면을 기존 정적 배포(S3 + CloudFront)로 서비스한다.
2. THE SYSTEM SHALL 3D 라이브러리 추가로 늘어나는 화면 용량을 1MB 안으로 유지한다.
3. THE SYSTEM SHALL 트윈 API를 기존 Lambda Function URL 하나에 경로로 추가한다.
