---
name: site-onboard
description: 새 현장(캠퍼스·스마트팜·축사·공장)을 CSV와 도면 사진만으로 이 대시보드에 붙일 때 — "현장 추가", "온보딩", "새 데이터셋", "스마트팜/축사 적용", "site.yaml". sites/<id> 패키지를 만들고 python -m onboard 로 data/sites/<id> 를 만든다.
---
<!-- 위치 안내: Claude Code 스킬로 쓰려면 이 폴더를 .claude/skills/site-onboard/ 로 복사한다 (작업 폴더 샌드박스에서 .claude/ 쓰기가 막혀 여기 둠) -->

# 현장 온보딩 (site-onboard)

**언제**: 다른 현장 데이터를 같은 화면·AI로 보고 싶을 때. 코드는 고치지 않는다 — 현장 패키지만 만든다.

## 1. 폴더 준비 (`sites/<id>/`)
- `site.yaml` — `sites/_template/site.yaml` 복사 후 채우기 (이름·분야·용어·미터·일정·기준 미터·확인 항목·데이터 라벨)
- `data/buildings.csv` — `building_id, name, site, use, sqm`
- `data/meters.csv` — `building_id, timestamp, meter, value` (긴 형식, 15분·1시간 간격)
- `data/weather.csv` — `site, timestamp, air_temp` (선택: 있으면 기온 보정)
- `plans/*.png|jpg` — 층별 도면 사진 (선택, 파일 이름에 층 번호)
- 원본이 다른 형식이면 변환 스크립트를 `data_prep/sites/<id>.py` 로 두고 위 CSV를 만든다(예: agc4).

## 2. 실행
```bash
python -m onboard sites/<id>                 # 결과 data/sites/<id>/
python -m onboard sites/<id> --no-plans      # 도면 추출 빼기
python -m onboard sites/<id> --provider bedrock
```
도면 추출에는 Pillow가 필요하다: `pip install -r data_prep/requirements-dev.txt` (없으면 도면만 건너뜀).

## 3. 결과 확인
- `data/sites/<id>/onboard-report.html` — 기간·행 수·미터·기온 유무·묶음·이상 탐지 요약·도면 방 수·주의
- 도면: `data/sites/<id>/overlay_<층>.png` 를 열어 사각형이 방과 맞는지 사람이 본다
- API: `GET /datasets`, `GET /meta?dataset=<id>` (profile 포함), `POST /ask {"question", "dataset": "<id>"}`
- 로컬: `LLM_PROVIDER=rule python -m backend.server`
- 배포: `infra/deploy_backend.sh` 가 `data/sites/*` 를 함께 넣고 현장마다 미리 계산한다

## 4. 흔한 오류
| 메시지 | 고치는 법 |
|---|---|
| site.yaml 에 name 이 없습니다 | 필수 키: id·name·domain |
| 모르는 미터 이름 | site.yaml `meters:` 에 그 이름을 적는다 (표시 이름·단위) |
| 표 만들기(build.py) 실패 | meters.csv 시각 형식, building_id 가 buildings.csv 와 같은지 |
| 날짜 'x' 는 MM-DD | calendar 의 from/to 형식 |
| Pillow 없음 → 도면 추출을 건너뜀 | `pip install -r data_prep/requirements-dev.txt` |

## 지켜야 할 것
- 실측·추정·가상을 `data_label` 에 반드시 구분해 적는다(화면에 항상 표시).
- `id: pnu` 는 기본 현장이라 쓸 수 없다.
