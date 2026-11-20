# 현장 프로필 + 온보딩 스킬 — "CSV와 도면만 있으면 어느 현장이든"

## 상태 (새 세션은 여기부터)
- 현재 단계: 1 설계 고정 → 2 구현 착수
- 통과한 예시: 없음
- 막힌 것: 스마트팜·축사 공개 데이터 조사 중(/tmp/advrev/farm-data.md)
- 결정 대기: 없음 (사용자 결정 2026-11-21: 생성 스킬 + 현장 프로필 / 공개 데이터 + 가상 도면 / 시간 제한 없음 / 의도 = 고도화·차별성)
- 배포 주의: main은 보안 PR #57 병합 상태 — B가 `infra/09_api_origin.sh`를 실행하기 전엔 프론트 배포 금지(401)

## 의도
부산대 데모가 아니라 **"현장 패키지(CSV + 도면 사진 + 프로필 한 장)를 넣으면 같은 품질의 AI 에너지 대시보드·3D 트윈이 뜨는 틀"**임을 증명한다. 차별점: 캠퍼스에서 만든 이상 탐지·원인 설명·3D가 **스마트팜·축사**에 코드 수정 없이 붙는다(에너지비 비중이 가장 크고 전문 인력이 없는 현장).

## 구조
```
sites/<id>/                      ← 현장 패키지 (사람이 준비하는 것)
  site.yaml                      프로필: 이름·분야·용어·미터·일정·이상 규칙·확인 항목
  data/buildings.csv, meters.csv, weather.csv(선택)   표준 CSV (data_prep/adapters.py 형식)
  plans/*.png|jpg                층별 도면 사진(선택)
        │  python -m onboard sites/<id>   (= .claude/skills/site-onboard)
        ▼
  1 CSV 검사·표 생성 (build.py, 프로필의 일정·미터)      → data/sites/<id>/*.parquet, meta.json
  2 도면 사진 → 방 JSON (Bedrock 비전, 사람 확인용 겹침 그림) → floorplan.json (IT관과 같은 형식)
  3 프로필 → profile.json (화면·답변 용어)
  4 품질 보고서 (행 수·결측·이상 탐지 결과·도면 추출 신뢰도)  → onboard-report.html
        ▼
같은 백엔드·화면이 ?site=<id> 로 그대로 동작
```

## 예시 (★ = 반드시 통과)
1. ★ `sites/pnu` 프로필로 지금 부산대 화면·답변이 **그대로** 나온다(회귀 없음: pytest 전부, 첫 화면 제2공학관 5월 +85.1%).
2. ★ `sites/farm-demo`(축사 또는 온실, 공개 데이터 기반)로 온보딩 1회 실행 → 대시보드 첫 화면에 "○○동 ○월 예상 대비 +N%" 꺾은선, 질문 "3동 왜 많이 썼어?"에 축사 용어로 답("입식·출하 일정 보정", "환기팬·보온등 확인").
3. ★ 도면 사진 1장 → 방 사각형 JSON → 3D에서 방을 눌러 사용량이 보인다. 추출 결과는 원본 사진 위에 겹쳐 그린 확인 그림으로 사람이 검수.
4. 화면·답변의 "캠퍼스/건물/호실/학사일정/수업"이 프로필 용어로 바뀐다(농장/동/칸/사육 일정/입식).
5. 온보딩 보고서 한 장: 무엇을 읽었고, 무엇이 빠졌고(기온 없음 등), 이상 탐지 몇 건, 도면 방 몇 개.
6. 발표 1장: "같은 엔진, 다른 현장" — 부산대 ↔ 축사 화면 나란히.

## 하지 않는 것
- 실시간 센서 수집·제어(IoT 연결)
- 앱 안 업로드 화면(파일은 저장소/S3에 올리고 온보딩을 실행)
- 공개 데이터가 없는 값을 실측처럼 표시 — 추정·가상은 항상 라벨

## 프로필 (site.yaml) 초안
```yaml
id: farm-demo
name: ○○ 축사 (공개 데이터 기반)
domain: livestock            # campus | smartfarm | livestock | factory
terms: {site: 농장, unit: 동, subunit: 칸, unit_plural: 동, schedule: 사육 일정, occupied: 입식}
meters: {electricity: {label: 전기, unit: kWh}, water: {label: 물, unit: m³}}
calendar:                    # 예상 사용량 보정에 쓰는 일정(학사일정 자리)
  - {label: 출하 후 공사(空舍), from: 03-01, to: 03-14}
anomaly: {z: 3, sudden_pct: 20, primary_meter: electricity}
checks:                      # '확인할 것' 기본 문구
  - 환기팬·보온등 가동 기록
  - 급수 누수
data_label: 공개 데이터(출처) + 가상 도면
```
