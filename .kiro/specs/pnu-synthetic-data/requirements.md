# Requirements: pnu-synthetic-data (C 데이터)

## Introduction
부산대 실측 전력 데이터를 구할 수 없어서, BDG2 실측 교육 건물 패턴을 **부산 기후 · 부산대 학사일정 · IT관 강의실 시간표** 조건으로
다시 만든 **부산대 시뮬레이션 데이터**를 두 단계로 만든다.
- **캠퍼스:** 전체 건물 강의실 시간표로 부산대 건물별 시간 단위 전력 사용량 (캠퍼스 지도·건물 비교)
- **IT관 디지털 트윈:** IT관 강의실 시간표로 층·강의실 단위까지 깊게 (평면도·층별 색칠·이상 위치)

- 정의: "BDG2 실측 패턴 기반, 부산대 조건을 반영한 시뮬레이션 시나리오". 부산대 실제 사용량 추정치가 아니다.
- 상태: **보류.** C가 변환 지시를 받기 전까지 코드 작업을 하지 않는다. 이 문서는 근거와 설계를 미리 정리한 것이다.
- 디지털 트윈: 화면·API는 `.kiro/specs/digital-twin/`(다른 담당), **트윈 데이터(층·방·시간표·방별 사용량)는 C 담당** (2026-11-20).
  방 단위 출력 형식은 그 스펙의 `twin_floors.json`, `twin_rooms`, `twin_schedule`, `twin_room_hourly`를 따른다.
- 기간 통일 (2026-11-20 팀 결정): 캠퍼스와 트윈 모두 **2026-01-01 ~ 2026-10-31**. 트윈 스펙 D1(초안 "가상 학기 2017-2")도 이 기간으로 바꾼다.

기준 문서: `.kiro/steering/product.md`, `data-schema.md`. 근거와 출처는 `design.md` 1장.

각 기준 옆 상태 표시
- ⬜ 아직 없음 · 🔍 자료 확인 필요 · ✅ 코드에 있음

## Requirement 1: 기간
**User Story:** 시설관리자로서, 지금 학기 기준으로 "지난주", "방학 대비"를 묻고 싶다.

#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL 2026-01-01 ~ 2026-10-31을 대상 기간으로 한다 (2026-11-20 결정). 기준일은 기간 안에서 정한다.
2. ⬜ THE SYSTEM SHALL 이 기간의 학기 시간표(1학기 · 여름계절 · 여름도약 · 2학기 9~10월)를 쓴다. 겨울계절(12월~)은 기간 밖이라 쓰지 않는다.
3. ⬜ THE SYSTEM SHALL 1~2월(겨울방학)처럼 시간표가 없는 기간은 수업 부하 없이 상시·냉난방 부하만 만든다.

## Requirement 2: 학사일정과 강의실 시간표
**User Story:** 관리자로서, 수업이 있는 층·시간에 전력이 늘고 방학·주말엔 주는 현실적인 패턴을 보고 싶다.

#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL 학기별 강의실 시간표(1학기, 여름계절, 여름도약, 2학기)를 해당 기간의 요일·시간에 반복 적용한다. 캠퍼스는 전체 건물 시간표, IT관은 IT관 시간표.
2. ⬜ THE SYSTEM SHALL 학기·계절학기·시험기간·방학 날짜를 부산대 공식 학사일정에서 가져온다. (자료 확보: `design.md` 1.4)
3. ⬜ THE SYSTEM SHALL 한국 공휴일(설·추석·대체공휴일 포함)을 휴일로 처리한다.
4. ⬜ THE SYSTEM SHALL '논문연구' 슬롯은 실제 재실이 아니므로 일반 수업보다 낮은 가중치로 반영한다.
5. ⬜ THE SYSTEM SHALL 시간표에 없는 공간(연구실·서버실·교수실·1층·지하)은 방 종류별 상시 부하로 채운다.

## Requirement 3: 기후
**User Story:** 관리자로서, 부산 날씨에 맞는 냉난방 사용을 보고 싶다.

#### Acceptance Criteria
1. 🔍 THE SYSTEM SHALL 기상청 ASOS 부산(지점 159) 시간별 기온으로 냉난방 부하를 계산한다.
2. ⬜ THE SYSTEM SHALL 기온을 바꿀 때 사용량도 BDG2에서 추정한 기온 민감도로 다시 계산한다 (기온만 바꾸지 않는다).

## Requirement 4: 규모(기준 총량)
**User Story:** 발표 청중으로서, 숫자 규모에 근거가 있기를 원한다.

#### Acceptance Criteria
1. 🔍 WHERE 건축HUB 건물에너지정보 API에서 부산대 지번의 월별 전기 사용량이 조회되면 THE SYSTEM SHALL 그 값에 IT관 면적 비율을 곱해 월 총량을 맞춘다.
2. 🔍 IF 1이 안 되면 THEN THE SYSTEM SHALL 2016년 부산대 논문의 캠퍼스 연간 사용량(원문 확인 후)을 기준으로 쓰고 "추정값"으로 표시한다.
3. ⬜ THE SYSTEM SHALL 월 총량만 맞춘 것을 시간별 정확성의 근거로 주장하지 않는다.
4. ⬜ THE SYSTEM SHALL 만든 월 사용량을 전남대 건물별 월 사용량(2020-01~10)과 비교해 규모·월별 모양을 확인한다. 전남대 값을 보정 기준으로 쓰지는 않는다. (`design.md` 1.5)

## Requirement 4-1: 캠퍼스 건물별 사용량
**User Story:** 관리자로서, 부산대 건물 중 어디가 많이 쓰고 어디가 이상한지 지도에서 보고 싶다.

#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL 전체 건물 시간표의 건물마다 시간 단위 사용량을 만든다 (건물 = 시간표의 건물코드).
2. 🔍 THE SYSTEM SHALL 건물별 연면적·용도를 근거로 규모를 정한다 (시간표만으로는 면적을 알 수 없다).
3. ⬜ THE SYSTEM SHALL 건물마다 시간표의 수업 슬롯 분포로 활동 부하 시간 모양을 정하고, 시간표에 없는 상시 부하는 용도별로 채운다.
4. ⬜ THE SYSTEM SHALL IT관 건물 값은 캠퍼스와 디지털 트윈에서 같은 값을 쓴다 (IT관 방 합계 = 캠퍼스의 IT관 값).

## Requirement 5: IT관 층·강의실 단위 (디지털 트윈)
**User Story:** 관리자로서, 어느 층·어느 방이 문제인지 보고 싶다.

#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL IT관 값을 층(2~10층 + 시간표 밖 층)과 강의실로 나눈다.
2. ⬜ THE SYSTEM SHALL 매시 층·방 합계 = IT관 건물 값을 지킨다.
3. ⬜ THE SYSTEM SHALL 강의실 코드 앞자리로 층을 정한다 (예: 1004 → 10층, 204 → 2층).

## Requirement 6: 이상 징후
**User Story:** 발표자로서, 이상 탐지와 원인 설명을 확실히 보여 주고 싶다.

#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL BDG2 실측 잔차(실제 이상 포함)를 유지한다.
2. ⬜ THE SYSTEM SHALL 데모용 이상을 소수(3~5개)만 추가로 심는다. 예: 수업 없는 토요일 새벽 특정 층 급증, 방학 중 냉방 가동, 시험기간 야간 과다.
3. ⬜ THE SYSTEM SHALL 심은 이상의 위치·시간·크기를 정답지(`tests/golden/`)에 문항으로 남긴다.

## Requirement 7: 표시와 개인정보
#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL 화면·답변·발표 자료에 "Simulated data (BDG2 Education 패턴 + 부산대 조건)"을 표시한다.
2. ⬜ THE SYSTEM SHALL 시간표의 교수 이름(`과목정보`, `강의실명`의 괄호 안 이름)을 데이터와 화면에 남기지 않는다. 방 종류와 수업 유형(학부/대학원)만 쓴다.

## Requirement 8: 형식과 검증
#### Acceptance Criteria
1. ⬜ THE SYSTEM SHALL 앱이 쓰는 테이블 형식(`energy_hourly`, `energy_daily`, `buildings`, `load_shape`, `model_coefs`, `meta.json`)을 그대로 따른다. 실제 BEMS 데이터로 바꿔도 앱이 동작한다는 근거가 된다.
2. ⬜ THE SYSTEM SHALL 음수 없음, 월 총량 일치, 층 합계 = 건물 값, 피크 시각이 수업 시간대에 오는지를 자동으로 확인한다.
3. ⬜ THE SYSTEM SHALL 정답지 채점(`tests/golden/check_golden.py`)을 새 데이터로 다시 만들어 통과시킨다.
