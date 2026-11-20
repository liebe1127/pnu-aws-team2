"""03_iam.sh 보조: Bedrock InvokeModel 권한의 Resource(JSON 배열)를 만든다.

사용: python3 bedrock_resources.py <MODEL_ID> <REGION> <ACCOUNT_ID> [foundation-model ARN ...]
- MODEL_ID가 추론 프로필(global./apac./us. 등 접두어)이면 프로필 ARN + foundation-model ARN(리전 *, 리전 없음)
- foundation-model ARN 인자(get-inference-profile 결과)가 없으면 접두어를 뗀 ID에 * 를 붙인다(버전 접미사 대비)
- 접두어가 없고 ARN 인자도 없으면 foundation-model ID로 보고 그 리전 ARN 하나

ARN 형식 근거: AWS Bedrock 리전 간 추론(cross-region inference) IAM 예시. global 프로필의 리전 없는 ARN
(arn:aws:bedrock:::foundation-model/...)은 기억 기반이라 미확인. 03 실행 후 /ask 1회로 AccessDenied가 없는지 확인한다.
"""
from __future__ import annotations

import json
import re
import sys

GEO = re.compile(r"^(global|apac|us|eu|jp|au|ca|us-gov)\.(.+)$")


def resources(model_id: str, region: str, account: str, fm_arns: list[str]) -> list[str]:
    fm_ids = sorted({a.split("foundation-model/", 1)[1] for a in fm_arns if "foundation-model/" in a})
    m = GEO.match(model_id)
    if not m and not fm_ids:
        return [f"arn:aws:bedrock:{region}::foundation-model/{model_id}"]
    res = [f"arn:aws:bedrock:{region}:{account}:inference-profile/{model_id}"]
    for f in fm_ids or [m.group(2) + "*"]:
        res.append(f"arn:aws:bedrock:*::foundation-model/{f}")
        res.append(f"arn:aws:bedrock:::foundation-model/{f}")
    return sorted(set(res))


if __name__ == "__main__":
    if len(sys.argv) < 4 or not all(sys.argv[1:4]):
        sys.exit("사용: bedrock_resources.py <MODEL_ID> <REGION> <ACCOUNT_ID> [foundation-model ARN ...]")
    for v in sys.argv[1:]:  # sed 치환(| 구분자)·JSON에 끼워 넣으므로 이상한 문자를 막는다
        if not re.fullmatch(r"[A-Za-z0-9:/._*-]+", v):
            sys.exit(f"허용되지 않는 문자: {v!r}")
    print(json.dumps(resources(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:])))
