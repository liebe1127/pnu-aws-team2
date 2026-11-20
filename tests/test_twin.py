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


def test_anomaly_only_310_in_august():
    from backend.tools import twin

    a = twin.week("2026-08-03", 7)["anomalies"]
    assert [x["room_id"] for x in a] == ["310"] and a[0]["pct"] >= 20


@pytest.mark.parametrize("start", ["2026-01-12", "2026-05-11", "2026-10-19"])
def test_no_anomaly_in_other_months(start):
    from backend.tools import twin

    assert twin.week(start, 7)["anomalies"] == []
