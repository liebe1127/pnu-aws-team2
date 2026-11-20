# API performance implementation plan
Contract-Version: 1

## Status
- 현재 단계: 구현·로컬 검증 완료, 배포 없음
- 확인: 최종 전체 테스트 52 passed, 18 skipped; 전후 162개 응답 동등성 확인
- 막힌 것: 없음. 배포 성능과 실제 Bedrock/Athena는 이번 범위 밖이므로 미검증으로 보고
- 사용자 결정 대기: 없음 (직접 수정 승인, 커밋·배포 금지)
- 다음: 배포 담당자가 실제 Lambda 목표를 재측정 (이번 코드 수정 범위 완료)

## Contract
- Source: 사용자 2026-11-20 성능 최적화 요청
- Goal: 응답 형식·숫자를 보존하면서 Lambda 요청 지연을 줄인다.
- Preserve: 가상 표시, 오류 상태, SQL 가드, Athena 자유 SQL, compose 품질, 사용자별 pin 기록.
- Non-goals: 배포, 커밋, 신규 AWS 리소스, 비밀값 접근, API 계약 수정.
- AC-1: /twin, /twin/room, /twin/anomalies의 실제 응답이 변경 전과 같다.
- AC-2: /meta·/briefing 반복 요청은 조회·compose를 반복하지 않고 사용자별 상태를 섞지 않는다.
- AC-3: handler import만으로 pandas/duckdb/langgraph/boto3/langchain_aws를 읽지 않는다.
- AC-4: 패키지 표가 있으면 고정 도구는 로컬 조회, 없으면 기존 엔진; 자유 SQL은 설정 엔진과 가드 유지.
- AC-5: 확실한 단일 질문만 understand 생략; 기간·조건·대화 맥락이 모호하면 기존 LLM; compose 유지.
- AC-6: 독립 도구 병렬 수행 후 입력 순서대로 결과·trace 결합; 개별 오류 격리.
- AC-7: `LLM_PROVIDER=rule .venv/bin/python -m pytest -q` 통과 및 동일 프로세스 조건의 전후 측정.

## Files and verification
- backend/db.py: 지연 pandas import, thread-safe 엔진 생성, 명시적인 정적 표 그룹 조회. tests/test_performance.py에서 Athena 경로 분리·누락 fallback 검증.
- backend/handler.py: 경로별 import, 정규화 site 기준 meta 캐시. tests/test_performance.py에서 fresh subprocess import·인증·캐시 변이 검증.
- backend/agent.py: briefing·compose bounded cache, 보수적인 빠른 계획, 병렬 tools. tests/test_performance.py에서 호출 수·기간·실패 재시도·순서·오류 검증.
- backend/tools/{analytics,twin}.py: 기존 SQL/계산 유지, 고정 조회만 static_q 사용.
- backend/config.py, backend/requirements.txt, infra/deploy_backend.sh: 기존 backend/meta 위치에 Parquet 포함, DuckDB 의존성 추가, 패키지 검증. 스크립트는 실행하지 않고 bash -n만 실행.
- scripts/benchmark_api.py: fresh process 별 handler import·첫 호출·warm 중앙값과 JSON 결과 기록. 실제 LLM을 쓰지 않으며 전후 숫자 동등성 비교.

## Execution checklist
- [x] steering/CLAUDE 읽기, 브랜치·변경 확인
- [x] 기존 테스트 실행
- [x] 회귀 테스트 먼저 작성·실패 확인
- [x] 코드 및 패키징 변경
- [x] 전체 테스트·전후 JSON 비교·구문 검증
- [x] 독립 검토 지적 반영 및 위험 보고

## Log
- 작업 폴더 data/에는 JSON과 원본 데이터 링크(data/data)만 있었음. 링크 원본은 읽기만 하고 Parquet를 작업 폴더 data/로 복사하여 기존 기본 설정에서 테스트함. 해당 데이터는 gitignore 대상.
- 로컬 rule 측정은 Athena 대기·Bedrock 추론·Lambda 실제 Init을 포함하지 않는다. 목표 달성 여부와 혼동하지 않는다.

## Verified results (2026-11-20)

`LLM_PROVIDER=rule .venv/bin/python -m pytest -q`: **52 passed, 18 skipped, 18.02s**.
`bash -n infra/deploy_backend.sh` 및 `git diff --check` 통과. 배포 스크립트 실행·AWS 호출·커밋 없음.

### Local route timings

단위 ms. 시나리오마다 새 프로세스 3회, 각 프로세스 첫 호출 후 warm 5회 중앙값. 첫 요청은 handler import 포함. Python 3.12, DuckDB 2.0.0, pandas 3.1.1, LLM_PROVIDER=rule. HTTP 전송·JSON 직렬화·Athena 대기·Bedrock 추론은 제외. 시스템 부하에 따른 변동이 있어 Lambda 수치로 환산하지 않는다.

| Endpoint/scenario | First before | First after | Warm before | Warm after |
|---|---:|---:|---:|---:|
| /meta | 1960.46 | 617.86 | 5.751 | 0.330 |
| /twin 동일 주 | 1790.00 | 698.23 | 0.050 | 4.488 |
| /twin 새 주 | 1638.95 | 397.88 | 127.745 | 43.158 |
| /twin/room | 1397.63 | 409.15 | 22.240 | 0.153 |
| /twin/anomalies | 1433.76 | 469.23 | 0.004 | 0.003 |
| /briefing | 1480.04 | 399.24 | 56.806 | 0.315 |
| /ask 호실 | 1524.06 | 919.93 | 38.671 | 7.847 |
| /ask 순위 | 1390.95 | 853.43 | 17.940 | 9.324 |
| /ask 원인 | 1742.31 | 852.30 | 45.475 | 22.963 |

- handler import 중앙값: 1183.13 → 3.25 ms. 지연 import는 비용 일부를 첫 해당 경로로 옮기므로 위 첫 요청 합계도 함께 기록.
- /ask 3종(호실·순위·원인)의 warm 중앙값: 38.67 → 9.32 ms (75.9% 감소). 실제 Bedrock 중앙값 목표 -30%의 실증은 아님.
- /twin 동일 주는 기존에도 캐시가 있었다. 방어적 복사로 수 ms 늘었으나 새 주 조회는 빨라졌고, 캐시 오염을 막는다.
- 9개 시나리오 × 6회 × 3프로세스 = 변경 전후 각각 162개 응답의 모든 숫자·필드 fingerprint 일치. trace 시간·사용자 pin 기록 제외, SQL에 ORDER BY가 없는 campus_map 행만 건물 키로 정렬하여 비교. 이상 목록과 순위/차트 행 순서는 그대로 비교.
- QUERY_ENGINE=athena + 원격 엔진 호출 차단 상태에서도 실제 로컬 Parquet로 9개 시나리오 54개 응답 일치. 이 모드의 프로세스 최대 RSS는 약 286 MiB. 실제 Lambda RSS는 미측정.
- 수치 원자료·응답 fingerprint: `docs/performance-results.json`. 재실행: `LLM_PROVIDER=rule .venv/bin/python scripts/benchmark_api.py --output /tmp/after.json`. 패키지 경로 확인: 같은 명령에 `--engine static --repeats 1`.

### Changes and expected effect

- `backend/db.py`, `backend/tools/analytics.py`, `backend/tools/twin.py`: 동일 SQL/집계를 패키지 Parquet로 처리. IT관 4개, 캠퍼스 분석 5개 표(합계 6.99 MiB). 정적 표 그룹별 DuckDB를 재사용하고 2 threads/128 MB buffer limit 적용. 해당 표가 없으면 기존 설정 엔진으로 fallback. 자유 SQL은 항상 기존 guard → engine() → Athena 경로를 유지.
- `backend/handler.py`, `backend/config.py`: 경로별 import와 meta cache. handler import만으로 pandas/DuckDB/LangGraph/boto3/langchain_aws를 불러오지 않음.
- `backend/agent.py`: (정규화 site, today, dataset, engine, model) briefing cache, 전체 입력·프롬프트·site·model별 compose cache. 실패·빈 답변은 캐시하지 않고 재시도. bounded cache와 deepcopy로 사용자·요청 간 변이 방지. 확실한 호실/순위 질문은 understand 1회 생략하며 compose는 유지. 복합·이력 질문은 LLM 해석 유지. 독립 fixed tools는 최대 3개 병렬 실행, 계획 순서대로 합침.
- `tests/test_performance.py`: lazy import, 경로 분리·숫자 동등성, cache isolation/retry, 보수적 fast plan, 실제 병렬 실행/오류 격리 검증. `tests/test_dataset_edges.py`: 기존 항상 참(`or True`) 검사 대신 기간 카드 428일·필드 정확 일치 검증.

### Deployment steps (not executed)

1. 기존 S3/Athena와 같은 버전의 `data/meta.json`, `data/twin_anomalies.json`, 9개 Parquet가 `data/` 바로 아래에 있는지 확인. 데이터는 gitignore 대상이므로 코드만 받으면 누락될 수 있다.
2. 배포 담당자가 수정된 `infra/deploy_backend.sh`로 재패키징·배포. `backend/requirements.txt`에 검증한 DuckDB 2.0.0 고정, manylinux_2_28 + manylinux2014 wheel 허용, `backend/meta/`에 Parquet 복사, 파일 누락·압축 해제 250 MiB 이상은 업로드 전에 중단. QUERY_ENGINE=athena 유지. 새 AWS 리소스나 설정 증설 없음.
3. 실제 Function URL에서 cold Init/첫 응답, 새 주·호실 warm, 같은 site/today briefing 재요청, 단순/복합/이력 /ask를 재측정. AWS 실측 숫자·S3 snapshot 동일성까지 확인해야 배포 목표 달성 판정 가능.

### Risks and review limits

- 캐시는 Lambda 인스턴스별 메모리라 새 인스턴스·새 입력은 첫 조회/LLM 비용이 든다. 표는 배포마다 교체하는 정적 snapshot 가정이다.
- 설치된 런타임 의존성 closure는 pyc 제외 약 239.6 MiB, Parquet 6.99 MiB로 250 MiB 제한 여유가 작다. 실제 deploy wheel ZIP 구성은 미검증이며 스크립트 크기 guard를 통과해야 한다. 모든 의존성의 lockfile을 새로 만들지는 않았다.
- 패키지 크기 증가가 Lambda 로딩에 미치는 영향과 실제 Bedrock/Athena 지연은 미측정. 요청된 실환경 Init <3s, /ask -30%를 달성했다고 주장하지 않는다.
- Athena 코드는 가드·pagination·형 변환 경로 유지 확인. export_athena.py는 timestamp ms/정수형 cast만 수행하며 여기서는 SQL·집계식을 변경하지 않았다. S3 원본과 현재 Parquet의 실데이터 동등성은 AWS 미접근으로 확인하지 않았다.
- 다른 계열 모델 CLI 검토는 도구·설정·세션 저장을 끈 일반 추론으로 시도했으나 90초 타임아웃으로 종료. 교차 계열 검토는 미완료이며 독립 실행 검수와 구분한다.
- fresh reviewer 독립 실행 22 passed; 기간 공백 파싱 지적 수정 후 직접 날짜 범위 확인. 최종 추가 테스트 포함 전체 결과는 위 52 passed.

배포 wheel 근거(2026-11-20 확인): [AWS Python 3.12 / AL2023 / glibc 2.34](https://aws.amazon.com/blogs/compute/python-3-12-runtime-now-available-in-aws-lambda/). 로컬 설치된 DuckDB wheel tag는 cp312-abi3-manylinux_2_27 / manylinux_2_28_x86_64. [DuckDB Python config 문서](https://duckdb.org/docs/2.0/clients/python/overview) 기준으로 연결별 threads와 memory_limit을 지정했다.
