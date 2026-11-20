import argparse
import sys
from pathlib import Path

from .core import OnboardError, onboard


def main() -> int:
    ap = argparse.ArgumentParser(prog="python -m onboard", description="현장 패키지 → 앱 데이터 (data/sites/<id>)")
    ap.add_argument("site", type=Path, help="현장 패키지 폴더 (site.yaml · data/ · plans/)")
    ap.add_argument("--out", type=Path, default=None, help="출력 상위 폴더 (기본 data/sites)")
    ap.add_argument("--no-plans", action="store_true", help="도면 사진 추출을 건너뛴다")
    ap.add_argument("--provider", default=None, help="도면 추출 비전 모델: claude_cli | bedrock (기본 환경변수)")
    a = ap.parse_args()
    try:
        res = onboard(a.site, out_root=a.out, plans=not a.no_plans, provider=a.provider)
    except OnboardError as e:
        print(f"온보딩 실패: {e}", file=sys.stderr)
        return 1
    print(f"완료: {res['out']}  (보고서 {res['report']})")
    for w in res["warnings"]:
        print(f"  주의: {w}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
