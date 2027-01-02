#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab OpenSees 非线性扩展端到端验收测试（零侵入 backend/nl_store.py）。"""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from backend.db_schema import ModelDB, ResultDBWriter, pack_f32
from backend.nl_store import NLResultReader, NLResultWriter, save_nl_config
from backend.opensees_nl_runner import compute_crack_record, pack_cracks_f32, resolve_member_override


def test_nl_store_roundtrip_and_compat():
    with tempfile.TemporaryDirectory() as td:
        mdb_path = os.path.join(td, "model.db")
        rdb_path = os.path.join(td, "result.db")

        mdb = ModelDB(mdb_path)
        assert mdb.save_project({"model": {"nodes": [], "members": [], "areas": []}})["ok"] is True
        w0 = ResultDBWriter(rdb_path)
        w0.set_meta("kind", "elastic_compat")
        w0.commit_and_publish()

        save_nl_config(
            mdb_path,
            {"members": {"12": {"elemType": "forceBeamColumn", "geomTransf": "Corotational"}}},
            [{"id": "NL_PUSH_X", "name": "推覆+X", "analysisType": "pushover", "nSteps": 50}],
        )
        nw = NLResultWriter(rdb_path)
        nw.write_step_scalar("NL_PUSH_X", 1, 0.1, 0.1, 320.5, 0.0, 0.012, 0.0, 0.001, 0.0, True, 1)
        nw.write_step_scalar("NL_PUSH_X", 2, 0.2, 0.2, 610.0, 0.0, 0.028, 0.0, 0.0023, 0.0, True, 2)
        disp_raw = pack_f32([0.0, 0.0, 0.0, 0.012, 0.0, -0.001])
        crack_rec = compute_crack_record(
            1.0, 2.0, 3.0, (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
            eps_x=0.0005, eps_y=0.0, gamma_xy=0.0, elem_area=0.04, eps_cr=1.0e-4,
        )
        assert crack_rec is not None
        nw.write_step_frame("NL_PUSH_X", 2, 0.2, 2, 3, disp_raw, b"", pack_cracks_f32([crack_rec]), {"algo": "KrylovNewton"})
        nw.write_case("NL_PUSH_X", "推覆+X", "pushover", 2, 1, True, {"direction": "X"})
        nw.write_envelope("NL_PUSH_X", {"maxBaseShear": 610.0, "maxDrift": 0.0023})
        nw.commit_and_close()

        nr = NLResultReader(rdb_path)
        cases = nr.list_cases()
        assert len(cases) == 1 and cases[0]["caseId"] == "NL_PUSH_X" and cases[0]["frameSteps"] == [2]
        sc = nr.get_scalars("NL_PUSH_X")
        assert len(sc) == 2 and abs(sc[1]["baseShearX"] - 610.0) < 1e-6
        fr = nr.get_frame("NL_PUSH_X", 2)
        assert fr is not None and fr["disp"] == disp_raw and len(fr["cracks"]) == 32
        env = nr.get_envelope("NL_PUSH_X")
        assert env is not None and abs(env["summary"]["maxBaseShear"] - 610.0) < 1e-6
    print("PASS: nl_store roundtrip + zero-interference compat")


def test_crack_geometry_and_override_priority():
    rec = compute_crack_record(
        0.0, 0.0, 0.0, (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
        eps_x=5.0e-4, eps_y=0.0, gamma_xy=0.0, elem_area=0.04, eps_cr=1.0e-4,
    )
    assert rec is not None
    x1, y1, z1, x2, y2, z2, w_mm, eps1 = rec
    assert abs(x2 - x1) < 1e-6
    assert abs((y2 - y1) - 0.09) < 1e-5
    assert abs(w_mm - 0.08) < 1e-5
    assert compute_crack_record(0, 0, 0, (1, 0, 0), (0, 1, 0), 0.5e-4, 0, 0, 0.04, 1.0e-4) is None

    ov = {
        "members": {"7": {"elemType": "beamWithHinges", "geomTransf": "Corotational"}},
        "groups": {"column": {"elemType": "forceBeamColumn", "geomTransf": "PDelta"}},
    }
    assert resolve_member_override(7, "column", ov)["elemType"] == "beamWithHinges"
    assert resolve_member_override(8, "column", ov)["elemType"] == "forceBeamColumn"
    assert resolve_member_override(9, "beam", ov)["elemType"] == "elasticBeamColumn"
    print("PASS: crack geometry + override priority")


if __name__ == "__main__":
    test_nl_store_roundtrip_and_compat()
    test_crack_geometry_and_override_priority()
    print("ALL OPENSEES NL TESTS PASSED!")
