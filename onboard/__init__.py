"""현장 온보딩: 현장 패키지(sites/<id>: site.yaml + data/*.csv + plans/*) → 앱이 바로 읽는 현장 데이터.

    python -m onboard sites/agc4                  # 결과: data/sites/agc4/ (parquet·meta.json·profile.json·floorplan.json·onboard-report.html)
    python -m onboard sites/agc4 --no-plans       # 도면 추출 건너뛰기
    python -m onboard sites/agc4 --provider bedrock

단계: ① 프로필 읽기·검사 → ② CSV 검사 → ③ 표 만들기(data_prep/build.py) → ④ 도면 사진 → 방 JSON(있으면)
      → ⑤ profile.json → ⑥ 품질 보고서. 실패는 사람이 읽을 한국어 문장으로 끝낸다(OnboardError).
"""
from .core import OnboardError, onboard  # noqa: F401
