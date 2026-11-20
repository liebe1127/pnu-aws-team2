# 데이터 교체 가이드 — CSV만 바꿔 끼우기

새 데이터(다른 학교·다른 기간)는 **아래 CSV 3개**를 한 폴더에 두고 한 줄을 실행하면 돼요.
```bash
./data_prep/run.sh my_csv      # 전처리 → data/ → data/athena → 열 검사 → 로컬 질문 확인
# 배포 담당: ./infra/06_data_tables.sh data/athena --replace --recreate && ./infra/deploy_backend.sh
```
앱 코드는 고치지 않아요. 기간·기준일·캠퍼스 목록·미터 종류·데이터 이름은 데이터에서 정해져 `data/meta.json`으로 앱에 전달돼요.
예시 데이터 생성기: `python data_prep/examples/make_sample.py <폴더>`(가상 대학, 한국어 열 이름)

## 1. buildings.csv (건물 1행)
| 열 | 필수 | 별칭(한국어 가능) | 설명 |
|---|---|---|---|
| building_id | ✓ | 건물ID, id | meters.csv와 같은 값 |
| site | ✓ | 캠퍼스, site_id, campus | 캠퍼스(화면의 캠퍼스 선택) |
| use | ✓ | 용도 | 강의, 실험, 기숙사 등 자유 |
| sqm | ✓ | 연면적, 면적 | m². 면적당 사용량·단위 검사에 씀 |
| name |  | 건물명, 이름 | 없으면 building_id. 같은 이름이 있으면 "이름(캠퍼스)" |
| country |  | 나라, 국가 | 공휴일 나라(KR, US, GB…). 없으면 dataset.json의 country |

## 2. meters.csv (long 형식, 1행 = 건물×미터×시각)
| 열 | 필수 | 별칭 | 설명 |
|---|---|---|---|
| building_id | ✓ | 건물ID | |
| timestamp | ✓ | 측정시각, 일시, ts, 시각 | 현지 시각. 15분 단위면 시간 합계로 묶음 |
| meter | ✓ | 미터, 에너지원 | 전기·냉수·증기·온수·가스(한국어/영어). 다른 이름도 그대로 통과 |
| value | ✓ | 사용량, kwh | kWh |

## 3. weather.csv (선택, 1행 = 캠퍼스×시각)
| 열 | 별칭 | 설명 |
|---|---|---|
| site | 캠퍼스 | buildings.csv의 site와 같은 값 |
| timestamp | 일시, 측정시각 | |
| air_temp | 기온, temp | ℃. 없으면 기온 보정 없이 주말·휴일·방학만으로 예상 사용량을 만들어요 |

## 4. dataset.json (선택)
```json
{"name": "부산대학교", "country": "KR", "default_site": "장전캠퍼스",
 "breaks": [["07-01", "08-31"], ["12-22", "02-28"]], "closures": [["12-30", "01-02"]],
 "today": null}
```
- breaks: 방학(학기 외) 구간 `MM-DD`. 교육 건물이 아니면 `[]`
- closures: 공휴일 외 휴관 구간
- today: 비우면 "지난주"에 이상이 가장 뚜렷한 주 다음 월요일로 자동 선택

## 자동 처리
결측 ≤3시간 보간, 급등·계량 0 연속·단위 불일치 표시/제외, 기온(난방도·냉방도)·주말·휴일·방학 보정 예상 사용량, 잔차 z, 24시간 곡선 패턴 묶음.
겨울에만 쓰는 난방(가스·증기·온수)·여름에만 쓰는 냉방은 "쓰는 계절"만 보고 판단해서 지우지 않아요.

## 검증
`python -m pytest -q tests/test_dataset_swap.py` — BDG2가 아닌 가상 대학(한국어 열, 한국 공휴일, 2023~2024, 계절 가스, 정답을 아는 이상 징후)으로 전처리 → 앱 → 질문까지 확인해요.
