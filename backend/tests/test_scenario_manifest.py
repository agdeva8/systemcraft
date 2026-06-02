"""Test scenario_db_name helper and manifest endpoint logic."""

import json
import os
from pathlib import Path
from unittest.mock import patch

import pytest

from catalog_data import INTERNALS_SERVICES, SCENARIOS, get_topology, scenario_db_name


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
        "topology": get_topology(scenario, state),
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


# ── topology in manifest ─────────────────────────────────────────────────────


def test_manifest_has_topology_field():
    """Manifest includes a 'topology' dict with 'base' and 'addable' keys."""
    manifest = _build_manifest("url_shortener", "state0_baseline")
    assert "topology" in manifest
    assert isinstance(manifest["topology"], dict)
    assert "base" in manifest["topology"]
    assert "addable" in manifest["topology"]


def test_manifest_topology_stream_proc_base():
    """stream_proc state0_baseline topology.base is ['app','postgres']."""
    manifest = _build_manifest("stream_proc", "state0_baseline")
    assert manifest["topology"]["base"] == ["app", "postgres"]


def test_manifest_topology_stream_proc_addable_has_kafka():
    """stream_proc state0_baseline addable contains kafka with addsState state1_kafka."""
    manifest = _build_manifest("stream_proc", "state0_baseline")
    kafka_entries = [a for a in manifest["topology"]["addable"] if a["id"] == "kafka"]
    assert len(kafka_entries) == 1
    assert kafka_entries[0]["addsState"] == "state1_kafka"
    assert kafka_entries[0]["name"] == "Kafka"
    assert kafka_entries[0]["port"] == ":9092"


def test_manifest_topology_stream_proc_state1_kafka_no_addable():
    """stream_proc state1_kafka has no addable components."""
    manifest = _build_manifest("stream_proc", "state1_kafka")
    assert manifest["topology"]["addable"] == []


def test_manifest_topology_url_shortener_addable_redis():
    """url_shortener state0_baseline addable contains redis with addsState state1_cache."""
    manifest = _build_manifest("url_shortener", "state0_baseline")
    redis_entries = [a for a in manifest["topology"]["addable"] if a["id"] == "redis"]
    assert len(redis_entries) == 1
    assert redis_entries[0]["addsState"] == "state1_cache"


# ── get_topology unit-level ──────────────────────────────────────────────────


def test_get_topology_stream_proc_state0_baseline():
    """Directly test get_topology for stream_proc state0_baseline."""
    t = get_topology("stream_proc", "state0_baseline")
    assert "base" in t
    assert "addable" in t
    assert t["base"] == ["app", "postgres"]
    assert any(a["id"] == "kafka" and a["addsState"] == "state1_kafka" for a in t["addable"])


def test_get_topology_unknown_scenario_defaults():
    """Unknown scenario returns default topology."""
    t = get_topology("nonexistent", "state0_baseline")
    assert t["base"] == ["app", "postgres"]
    assert t["addable"] == []


def test_get_topology_unknown_state_defaults():
    """Unknown state returns default topology."""
    t = get_topology("url_shortener", "nonexistent_state")
    assert t["base"] == ["app", "postgres"]
    assert t["addable"] == []
