"""도면 사진 → 방 JSON 추출기: LLM을 가짜로 바꾼 단위 시험 (정리 규칙·겹침·번호·overlay·계약)."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "data_prep"))
import floorplan_extract as F  # noqa: E402

RAW = {
    "floor": None,
    "outline": {"x": 0.1, "y": 0.2, "w": 0.8, "h": 0.6},
    "rooms": [
        {"room_id": "310", "name": "SW실습실", "use": "실습실", "x": 0.1, "y": 0.2, "w": 0.2, "h": 0.3, "confidence": 0.9},
        {"room_id": "310", "name": "SW실습실 중복", "use": "실습실", "x": 0.11, "y": 0.21, "w": 0.19, "h": 0.29, "confidence": 0.4},  # 겹침 → 뺌
        {"room_id": "309", "name": "", "use": "랩", "x": 0.3, "y": 0.2, "w": 0.2, "h": 0.3, "confidence": 0.8},  # 동의어 → 연구실
        {"room_id": "309", "name": "", "use": "강의실", "x": 0.5, "y": 0.2, "w": 0.2, "h": 0.3, "confidence": 0.7},  # 중복 번호 → 309-2
        {"room_id": "", "name": "남자화장실", "use": "화장실", "x": 0.7, "y": 0.5, "w": 0.1, "h": 0.3, "confidence": 0.6},  # 이름 → 번호
        {"room_id": "", "name": "", "use": "기타", "x": 0.8, "y": 0.6, "w": 0.15, "h": 0.25, "confidence": 0.2},  # 임시 번호
        {"room_id": "999", "name": "밖", "use": "강의실", "x": 0.0, "y": 0.0, "w": 0.05, "h": 0.05, "confidence": 0.9},  # 외곽선 밖 → 뺌
        {"room_id": "311", "name": "넘침", "use": "교수실", "x": 0.85, "y": 0.2, "w": 0.3, "h": 0.2, "confidence": 0.9},  # 오른쪽 넘침 → 잘림
    ],
    "warnings": ["테스트"],
}


def test_normalize_coords_overlap_ids():
    fl, warn = F.normalize(RAW, (1000, 500))
    ids = [r["room_id"] for r in fl["rooms"]]
    assert fl["floor"] == 3  # 호실 번호 앞자리 다수결
    assert "999" not in ids  # 외곽선 밖
    assert ids.count("310") == 1  # 겹친 중복은 하나만
    assert "309" in ids and "309-2" in ids  # 중복 번호 구분
    assert "남자화장실" in ids  # 번호 없는 방은 이름을 번호로
    assert any(i.endswith("?") for i in ids)  # 이름도 번호도 없으면 임시 번호
    for r in fl["rooms"]:
        assert 0 <= r["x"] <= 1 and 0 <= r["y"] <= 1 and r["x"] + r["w"] <= 1.0005 and r["y"] + r["h"] <= 1.0005
        assert r["use"] in F.USES and r["in_timetable"] is False
    r310 = next(r for r in fl["rooms"] if r["room_id"] == "310")
    assert r310["x"] == 0 and r310["y"] == 0 and r310["w"] == 0.25 and r310["h"] == 0.5  # 이미지 비율 → 외곽선 비율
    assert next(r for r in fl["rooms"] if r["room_id"] == "309")["use"] == "연구실"
    assert fl["aspect"] == round((0.8 * 1000) / (0.6 * 500), 2)
    assert any("겹쳐서" in w for w in warn) and any("중복 번호" in w for w in warn)


def test_normalize_floor_fallback_and_no_outline():
    fl, warn = F.normalize({"rooms": [{"room_id": "", "name": "창고", "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}]}, (100, 100), 7)
    assert fl["floor"] == 7 and any("외곽선" in w for w in warn) and any("파일 이름" in w for w in warn)


def test_parse_json_codeblock():
    assert F._parse_json('```json\n{"a": 1}\n```')["a"] == 1
    with pytest.raises(ValueError):
        F._parse_json("모르겠어요")


def test_compare_metrics():
    gt = {"floor": 3, "rooms": [{"room_id": "301", "x": 0, "y": 0, "w": 0.5, "h": 1}, {"room_id": "302", "x": 0.5, "y": 0, "w": 0.5, "h": 1}]}
    pr = {"floor": 3, "rooms": [{"room_id": "301", "x": 0, "y": 0, "w": 0.5, "h": 1}, {"room_id": "303", "x": 0.55, "y": 0, "w": 0.45, "h": 1}]}
    m = F.compare(gt, pr)
    assert m["recall"] == 1.0 and m["precision"] == 1.0 and m["id_match"] == 0.5 and m["wrong_id"] == [("302", "303")]
    assert 0.9 < m["mean_iou"] < 1.0


def test_floor_from_name():
    assert F._floor_from_name(Path("IT관_3F.jpg")) == 3 and F._floor_from_name(Path("10층.png")) == 10


def test_extract_contract_with_fake_llm(tmp_path):
    PIL = pytest.importorskip("PIL")  # noqa: F841 — 그림 저장에 필요(가상환경에 없으면 건너뜀)
    from PIL import Image

    img = tmp_path / "3F.png"
    Image.new("RGB", (1000, 500), "white").save(img)
    bad = tmp_path / "4F.png"
    Image.new("RGB", (200, 100), "white").save(bad)

    def fake(path, prompt):
        assert "JSON" in prompt
        if path.name == "4F.png":
            return "읽을 수 없음"  # 한 장 실패해도 나머지는 계속
        return json.dumps(RAW)

    out = tmp_path / "out"
    plan = F.extract([img, bad], out, llm=fake, building="시험동")
    assert plan["building"] == "시험동" and len(plan["floors"]) == 1 and plan["floors"][0]["floor"] == 3
    assert "_outline_px" not in plan["floors"][0]
    saved = json.loads((out / "floorplan.json").read_text())
    assert saved["floors"][0]["rooms"] == plan["floors"][0]["rooms"]
    rep = json.loads((out / "extract-report.json").read_text())
    assert rep["images"][0]["ok"] and rep["images"][0]["overlay"] == "overlay_3.png" and not rep["images"][1]["ok"]
    assert (out / "overlay_3.png").exists() and Image.open(out / "overlay_3.png").size == (1000, 500)
