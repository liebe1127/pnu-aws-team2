---
inclusion: always
---

# Structure

## 폴더와 소유자 (자기 폴더만 수정)
| 폴더 / 파일 | 소유 | Kiro spec |
|---|---|---|
| `frontend/` | A 화면과 데모 | widget-ui |
| `infra/`, `backend/handler.py`, `backend/tools/dashboard.py` | B 인프라와 배포 | infra-deploy |
| `data_prep/`, `backend/tools/analytics.py` | C 데이터와 외부 연동 | data-pipeline, anomaly-similar |
| `backend/agent.py`, `backend/tools/query.py`, `prompts/` | D 에이전트와 도구 | agent-core |
| `.kiro/steering/` | 공동 (변경 시 팀에 공유) | - |

## Git
- 역할별 브랜치에서 작업, task 하나 끝날 때마다 commit
- main 병합은 H+6 · H+12 · H+18
- 다른 사람 폴더의 파일을 고쳐야 하면 직접 고치지 말고 소유자에게 요청한다.
- API 형식이나 테이블 구조를 바꾸려면 `api-contract.md` / `data-schema.md`를 먼저 고치고 공유한다.

## 개발 순서
- A는 `api-contract.md` 형식대로 mock 응답을 만들어 백엔드보다 먼저 화면을 개발한다.
- C의 통합 데이터가 늦으면 D·A는 mock 데이터로 계속 개발한다.
