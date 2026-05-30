"""Test scenario_db_name helper and manifest endpoint logic."""

import json
import os
from pathlib import Path
from unittest.mock import patch

import pytest

from catalog_data import INTERNALS_SERVICES, SCENARIOS, scenario_db_name


# ── scenario_db_name ───────────────────────────────────────────────────────────


def test_scenario_db_name_url_shortener():
    assert scenario_db_name("url_shortener") == "urlshortener"


def test_scenario_db_name_stream_proc():
    assert scenario_db_name("stream_proc") == "analytics"


def test_scenario_db_name_unknown_falls_back():
    assert scenario_db_name("nonexistent_scenario") == "postgres"


def test_scenario_db_name_default():
    assert scenario_db_name("") == "postgres"


# ── manifest dict structure ────────────────────────────────────────────────────


def _build_manifest(scenario: str, state: str = "state0_baseline") -> dict:
    """Replicate the manifest-building logic from main.py for testing."""
    scenario_entry = next((s for s in SCENARIOS if s["id"] == scenario), None)
    datastores = list(scenario_entry["stack"]) if scenario_entry else []

    terminals = list(datastores) + ["app"]
    internals = [ds for ds in datastores if ds in INTERNALS_SERVICES]

    # code_files: simulate with the real directory if it exists
    _INFRA_ROOT = Path(__file__).parent.parent.parent
    app_dir = _INFRA_ROOT / "infra" / "scenarios" / scenario / "app"
    code_files_list: list[dict] = []
    if app_dir.exists():
        for py_file in sorted(app_dir.rglob("*.py")):
            rel = py_file.relative_to(app_dir)
            content = py_file.read_text()
            code_files_list.append({
                "path": f"app/{rel}",
                "hasTodo": "# TODO" in content,
            })

    return {
        "scenario": scenario,
        "state": state,
        "datastores": datastores,
        "terminals": terminals,
        "internals": internals,
        "code_files": code_files_list,
    }


def test_manifest_stream_proc_datastores():
    """stream_proc manifest lists kafka and postgres in datastores."""
    manifest = _build_manifest("stream_proc")
    assert "kafka" in manifest["datastores"]
    assert "postgres" in manifest["datastores"]


def test_manifest_stream_proc_terminals():
    """stream_proc terminals include datastores + 'app'."""
    manifest = _build_manifest("stream_proc")
    assert "kafka" in manifest["terminals"]
    assert "postgres" in manifest["terminals"]
    assert "app" in manifest["terminals"]


def test_manifest_stream_proc_internals():
    """stream_proc internals include kafka and postgres (both have internals endpoints)."""
    manifest = _build_manifest("stream_proc")
    assert "kafka" in manifest["internals"]
    assert "postgres" in manifest["internals"]


def test_manifest_url_shortener_datastores():
    """url_shortener manifest lists postgres and redis."""
    manifest = _build_manifest("url_shortener")
    assert "postgres" in manifest["datastores"]
    assert "redis" in manifest["datastores"]


def test_manifest_url_shortener_internals():
    """url_shortener internals include postgres and redis."""
    manifest = _build_manifest("url_shortener")
    assert "postgres" in manifest["internals"]
    assert "redis" in manifest["internals"]


def test_manifest_code_files_has_path_prefix():
    """All code file paths start with 'app/'."""
    manifest = _build_manifest("stream_proc")
    for cf in manifest["code_files"]:
        assert cf["path"].startswith("app/")
        assert isinstance(cf["hasTodo"], bool)


def test_manifest_scenario_and_state_present():
    """Manifest always contains scenario and state keys."""
    manifest = _build_manifest("stream_proc", "state1_partitioned")
    assert manifest["scenario"] == "stream_proc"
    assert manifest["state"] == "state1_partitioned"
