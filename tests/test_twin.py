"""IT관 가상 트윈 조회 (/twin). data/it_room_hourly.parquet 이 있을 때만 실행."""
import os

os.environ.setdefault("LLM_PROVIDER", "rule")

import pytest  # noqa: E402

from backend import config  # noqa: E402

pytestmark = pytest.mark.skipif(not (config.DATA_DIR / "it_room_hourly.parquet").exists(),
                                reason="it_room_hourly.parquet 없음 (C의 pnu 데이터)")


def test_week_shape_and_virtual_flag():
    from backend.tools import twin

    r = twin.week("2026-08-03", 7)
    assert r["start"] == "2026-08-03T00:00" and r["hours"] == 168 and r["virtual"] is True
    assert len(r["rooms"]) == 176
    assert all(len(v) == 168 for v in r["rooms"].values())


def test_vacation_room_310_runs_all_day():
    from backend.tools import twin

    v = twin.week("2026-08-03", 1)["rooms"]["310"]
    assert min(v) > 1.0  # 방학인데 밤에도 켜져 있음 (C의 이상 시나리오 A1)


@pytest.mark.parametrize("start,days", [("2026-13-01", 7), ("2025-12-31", 7), ("2026-08-03", "x")])
def test_bad_input(start, days):
    from backend.tools import twin

    with pytest.raises(twin.TwinError):
        twin.week(start, days)


def test_period_comes_from_data():
    """기간을 코드에 박지 않는다: it_room_hourly의 첫날·마지막 날과 같아야 한다 (데이터를 바꾸면 따라 바뀜)."""
    from datetime import timedelta

    from backend import db
    from backend.tools import twin

    r = db.static_q("SELECT MIN(ts) AS a, MAX(ts) AS b FROM it_room_hourly", db.TWIN_TABLES)
    first, last = twin.period()
    assert (str(first), str(last)) == (str(r.a.iloc[0])[:10], str(r.b.iloc[0])[:10])
    d = twin.default_week_start()
    assert first <= d <= last and (d.weekday() == 0 or d == first) and last - d < timedelta(days=7)
    with pytest.raises(twin.TwinError):
        twin.week(str(last + timedelta(days=1)), 7)
