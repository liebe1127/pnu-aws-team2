# Requirements: pnu-synthetic-data (C 데이터)

## Introduction
부산대 건물별 실측 에너지 데이터를 구할 수 없어서, 공개 자료로 **부산대 장전캠퍼스 2026년 1~10월 가상 전기·가스 데이터**를 만든다.

| | IT관 | 장전캠 64개 건물 |
|---|---|---|
| 단위 | 방(176) × 월·일·시간, 전기 | 건물 × 월·일·시간, 전기·가스 |
| 용도 | 데모 (디지털 트윈·방별 비교) | 캠퍼스 지도·건물 비교·이상 탐지 |
| 근거 | IT관 전기 + IT관 시간표·도면 | 국토부 건물에너지(장전동 산30) 실측 월값 + 전남대 건물 비율 + 연면적 + 학사일정 + BDG2 하루 기록 + 부산 기온 |

- 정의: "부산대 캠퍼스 실측 월값과 공개 자료를 바탕으로 만든 가상 데이터". 건물별·방별 값은 부산대 실측이 아니다.
- 월이 기준이고, 일·시간은 월 합계를 유지한 채 나눈다 (`design.md` 3.4). 실측 반영은 `design.md` 3.5.
- 상태: 2026-11-20 생성 완료 (`data_prep/build_pnu.py`, 결과 `design.md` 8장). 앱 연결은 남음 (8.4).
- 수도는 근거 자료가 없어 만들지 않는다 (2026-11-20 결정).
- 트윈 화면·API는 `.kiro/specs/digital-twin/`(다른 담당), 트윈 데이터는 C 담당. 기간은 캠퍼스·트윈 모두 2026-01~10 (2026-11-20 팀 결정).

기준 문서: `.kiro/steering/product.md`, `data-schema.md`. 근거와 출처는 `design.md` 1장.

### 앱 기능 영향 (A·D와 공유 필요)
- 월·일·시간이 모두 있어 기존 기능(지난주·어제 질문, 일 단위 이상 탐지, 시간대 원인 설명, 24시간 모양, 트윈 시간 슬라이더)을 쓸 수 있다
- 달라진 점: 기간 2026-01~10, 기준일 2026-10-31, 미터는 전기·가스 2종(`meter` 열), IT관 방은 전기만

각 기준 옆 상태 표시
- ⬜ 아직 없음 · 🔍 일부 남음 · ✅ 코드에 있음

## Requirement 1: 기간과 단위
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 2026-01 ~ 2026-10의 월 10개를 기준으로, 일·시간 단위도 월 합계를 유지해 만든다.
2. ✅ THE SYSTEM SHALL 값의 단위를 kWh로 한다 (가스도 kWh 환산값).
3. ✅ THE SYSTEM SHALL 전기·가스를 만들고 수도는 만들지 않는다 (근거 없음).

## Requirement 2: 대상 건물
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 부산대 강의실 시간표(2026 2학기)의 건물 목록에서 장전캠퍼스 건물만 쓴다. 건물코드가 M(밀양)·Y·YH·X(양산)로 시작하는 건물은 뺀다.
2. ✅ THE SYSTEM SHALL 시간표는 건물 목록을 얻는 데만 쓴다. IT관 외 건물의 강의실 시간표 내용은 쓰지 않는다.
3. ✅ THE SYSTEM SHALL 시간표에 없지만 연면적 표에 있는 장전캠 주요 건물(새벽벌도서관, 중앙도서관, 대학본부, 사회관, 자유관)을 더하고, 효원문화회관(106, 상업시설 위주)은 빼서 64개로 한다.

## Requirement 3: 전남대 짝 건물
**User Story:** 발표 청중으로서, 건물별 숫자 규모가 실제 국내 대학 건물에 근거하길 원한다.

#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 부산대 건물마다 이름·용도가 가장 비슷한 전남대 건물(1개 또는 같은 용도 묶음)을 짝짓고, 짝 목록을 표로 남긴다.
2. ✅ THE SYSTEM SHALL 짝 건물의 2020년 월 사용량으로 부산대 건물 전기의 규모와 건물 사이 비율을 정한다 (캠퍼스 월별 모양은 Requirement 9).
3. ✅ THE SYSTEM SHALL 같은 전남대 묶음을 여러 부산대 건물에 쓸 때 연면적으로 규모 배율을 둔다 (`design.md` 3.1).
4. ✅ THE SYSTEM SHALL 짝이 마땅치 않은 건물(체육관, 학생회관, 연구동 등)은 가장 가까운 용도 묶음 평균을 쓰고 표에 "가정"으로 적는다.

## Requirement 4: 학사일정 반영
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 월마다 수업일 비율(학기·계절학기·방학·시험기간·공휴일)을 2026 부산대 학사일정으로 계산한다.
2. ✅ THE SYSTEM SHALL 전남대 2020 학사 상황(코로나 비대면)과 부산대 2026 학사일정의 차이를 월 보정 계수로 반영하거나, 반영하지 않으면 가정으로 적는다.
3. ✅ THE SYSTEM SHALL 여름도약 기간(07-22~08-18)은 IT관 시간표가 없으므로 방학으로 처리한다.
4. ✅ THE SYSTEM SHALL 부울경 2026 월평균기온의 평년차로 냉난방 달을 보정한다 (`design.md` 3.1-1, 계수는 가정. 실측 월 모양으로 맞춘 뒤에는 캠퍼스 전체에 같은 배율이라 상쇄됨).
5. ✅ THE SYSTEM SHALL 일·시간은 그날 부산 기온과 가까운 BDG2 날의 실제 기록으로 나눈다 (`design.md` 3.4).

## Requirement 5: IT관 방별 월 사용량
**User Story:** 관리자로서, IT관 어느 방이 어느 달에 많이 썼는지 보고 싶다.

#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL IT관 월 사용량(Requirement 3)을 도면의 방(176개)으로 나눈다.
2. ✅ THE SYSTEM SHALL 나눌 때 방 용도별 상시 부하(서버실·연구실 높게), 그 달 수업 시간(시간표 × 학사일정), 방 면적 비율을 쓴다.
3. ✅ THE SYSTEM SHALL 매월 방 합계 = IT관 월 사용량을 지킨다.
4. ✅ THE SYSTEM SHALL '논문연구' 수업 시간은 실제 재실이 아니므로 낮은 가중치로 반영한다.

## Requirement 6: 이상 징후
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 데모용 이상을 소수(2~3개)만 월 단위로 심는다. 예: 방학 달(8월) 특정 방 사용량이 학기 달 수준, 특정 건물 한 달 급증.
2. ✅ THE SYSTEM SHALL 심은 이상의 위치·월·크기를 정답지(`tests/golden/`)에 문항으로 남긴다.

## Requirement 7: 표시와 개인정보
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 데이터(meta_pnu.json)와 화면·답변·발표 자료에 "가상 데이터 (부산대 장전캠 실측 월 총량·모양 + 전남대 건물 비율 + BDG2 하루 기록 기반)"을 표시한다. 화면·답변 표시는 A·D 담당.
2. ✅ THE SYSTEM SHALL 시간표의 교수 이름(`과목정보`, `강의실명`의 괄호 안 이름)과 학사일정 화면의 개인 정보를 데이터·저장소에 남기지 않는다.

## Requirement 8: 형식과 검증
#### Acceptance Criteria
1. 🔍 THE SYSTEM SHALL 테이블 형식을 `data-schema.md`에 정하고 A·D와 공유한다 (형식 작성 완료, 공유 남음).
2. ✅ THE SYSTEM SHALL 음수 없음, IT관 방 합계 = IT관 값(월·시간), 시간 합계 = 월 값, 캠퍼스 전기 월 모양 = 실측 모양을 자동으로 확인한다.
3. ✅ THE SYSTEM SHALL 정답지를 새 데이터 기준으로 다시 만든다 (`tests/golden/golden_pnu.jsonl` 14문항, 채점은 앱 연결 후).

## Requirement 9: 부산대 실측 월값 (국토부 건물에너지)
#### Acceptance Criteria
1. ✅ THE SYSTEM SHALL 장전캠 지번(장전동 산30)의 2025-01~2026-07 월별 전기·가스 실측을 쓰고, 8~10월은 2025년 같은 달 × 2026/2025(1~7월) 비율로 채운다.
2. ✅ THE SYSTEM SHALL 캠퍼스 전기 월별 모양을 실측 모양에 맞추고, 전기 규모(10개월 합)와 건물 사이 비율은 Requirement 3을 따른다 (전기 파일은 일부 계약만 담긴 것으로 판단, `design.md` 3.5).
3. ✅ THE SYSTEM SHALL 가스 캠퍼스 총량 = 실측 × 64개 건물의 캠퍼스 연면적 몫으로 하고, 건물별은 연면적 비율로 나눈다 (가정).
4. ✅ THE SYSTEM SHALL IT관 방별 값은 전기만 만든다.
