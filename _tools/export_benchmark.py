"""Export what the benchmark page needs from a SpecScout_API checkout.

Runs inside the SpecScout_API repo (its `dev` branch, with the agent tools
set up for the dev server), not here:

    cd <SpecScout_API>
    uv run python <this repo>/_tools/export_benchmark.py \
        --run-id <benchmark run> \
        --truth-dataset-dir scripts/benchmarks/datasets/v4-beta-full-labeling-6 \
        --output-dir <folder>

then, in this repo, `python _tools/make_benchmark.py <folder>`.

Writes into the output folder:

- `run.json`: the run's grade from the dev server (benchmark-results agent
  tool, with categories and confidence bands per band);
- `slots.json`: every slot of the run with SpecScout's values, confidence and
  sources (benchmark-slots agent tool);
- `manual_rows.jsonl`: the labelling baseline, one row per slot: the
  reference, the first manual answer and both verdicts
  (`run_labeling_baseline.py`, with SpecScout's answers read through the
  agent tool instead of an analytics database copy);
- `manual_times.json`: the first manual research's time per product, from
  the decision timestamps (breaks over `--max-review-minutes` per slot left
  out, the slots without a time filled with the product's own mean);
- `dataset.json`: the test set's cases, spec definitions and reference
  labels (units, accepted alternates), copied from the truth dataset.

Not published (the folder starts with an underscore). Uses the API repo's
own modules, so it runs only there.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
from collections import defaultdict
from pathlib import Path
from uuid import UUID

sys.path.insert(0, os.getcwd())

from app.models.pydantic.enums import ConfidenceBandMode  # noqa: E402
from scripts.agent_tools.benchmark_results import collect_benchmark_results  # noqa: E402
from scripts.agent_tools.benchmark_slots import MAX_SLOTS_LIMIT, collect_benchmark_slots  # noqa: E402
from scripts.agent_tools.config import AgentEnvironment, read_environment_setup  # noqa: E402
from scripts.benchmarks.ground_truth.common import slot_key_for  # noqa: E402
from scripts.benchmarks.ground_truth.labeling_baseline import run_labeling_baseline as rlb  # noqa: E402
from scripts.benchmarks.ground_truth.labeling_baseline.history import ReviewKind  # noqa: E402
from scripts.benchmarks.ground_truth.labeling_baseline.timing import review_times  # noqa: E402


def write_json(path: Path, data: object) -> None:
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False, default=str) + "\n", encoding="utf-8", newline="\n")


def manual_times(decisions: list, case_ids: set[str], max_seconds: float) -> dict[str, dict[str, float]]:
    """Seconds of the first manual research per product. A product's slots
    without a review time (a break, the first decision of a session, a bulk
    write) count with the product's mean kept time."""
    first_slots: dict[str, set[str]] = defaultdict(set)
    for decision in decisions:
        case_id = decision.slot_key.split("::")[0]
        if decision.kind is ReviewKind.FIRST_LABELING and case_id in case_ids:
            first_slots[case_id].add(decision.slot_key)
    kept: dict[str, list[float]] = defaultdict(list)
    for review_time in review_times(decisions, max_seconds).kept:
        case_id = review_time.decision.slot_key.split("::")[0]
        if review_time.decision.kind is ReviewKind.FIRST_LABELING and case_id in case_ids:
            kept[case_id].append(review_time.seconds)
    times = {}
    for case_id, slot_keys in sorted(first_slots.items()):
        seconds = kept.get(case_id)
        if not seconds:
            continue
        times[case_id] = {
            "slots": len(slot_keys),
            "timed_slots": len(seconds),
            "seconds": sum(seconds) + (len(slot_keys) - len(seconds)) * statistics.mean(seconds),
        }
    return times


def dataset_facts(truth_dir: Path) -> dict[str, object]:
    cases = json.loads(next(truth_dir.glob("benchmark_cases_*.json")).read_text(encoding="utf-8"))
    specs = {}
    for path in sorted((truth_dir / "category_specs").glob("*.json")):
        export = json.loads(path.read_text(encoding="utf-8"))
        specs[export["category"]["name"]] = {
            spec["name"]: {
                "instance": spec.get("instance"),
                "unit": spec.get("unit"),
                "has_options": bool(spec.get("options")),
                "sub_values": spec.get("sub_values"),
            }
            for spec in export["specifications"]
        }
    golden = []
    for path in sorted((truth_dir / "golden_labels").glob("*.json")):
        golden.extend(json.loads(path.read_text(encoding="utf-8"))["slots"])
    return {"dataset_dir": truth_dir.as_posix(), "cases": cases, "specs": specs, "golden": golden}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--run-id", type=UUID, required=True, help="The graded benchmark run on the dev server.")
    parser.add_argument("--truth-dataset-dir", type=Path, required=True)
    parser.add_argument("--max-review-minutes", type=float, default=7.0,
                        help="A longer gap per slot counts as a break (default 7, decided 29 Nov 2026).")
    parser.add_argument("--output-dir", type=Path, required=True)
    arguments = parser.parse_args()
    out = arguments.output_dir
    out.mkdir(parents=True, exist_ok=True)
    setup = read_environment_setup()

    results = collect_benchmark_results(
        AgentEnvironment.dev, setup, run_id=arguments.run_id, include_categories=True,
        confidence_bands=ConfidenceBandMode("band"),
    )
    if results.run is None or results.confidence_bands is None:
        raise SystemExit(f"no graded run: {results.problem or results.confidence_bands_problem}")
    (out / "run.json").write_text(results.model_dump_json(indent=1) + "\n", encoding="utf-8", newline="\n")

    slots = collect_benchmark_slots(AgentEnvironment.dev, setup, run_id=arguments.run_id, max_slots=MAX_SLOTS_LIMIT)
    if slots.run is None or slots.more_slots_left:
        raise SystemExit(f"slots incomplete: {slots.problem or 'more slots left'}")
    (out / "slots.json").write_text(slots.model_dump_json(indent=1) + "\n", encoding="utf-8", newline="\n")

    payloads = {
        slot_key_for(str(slot.benchmark_case_id), slot.spec_name): (
            [{"value": value.value, "unit": value.unit, "sources": [], "confidence": None}
             for value in slot.returned_values] or None
        )
        for slot in slots.slots
    }
    truth_dir = arguments.truth_dataset_dir
    labeling_dir = rlb.DEFAULT_LABELING_DATASET_DIR / "labeling"
    decisions = rlb.read_human_decisions(labeling_dir)
    records = rlb.build_slot_records(
        slots=rlb.dataset_slots(truth_dir),
        golden_slots=rlb.load_golden_slots(truth_dir),
        decisions_by_slot=rlb.decisions_by_slot(decisions),
        proposals_by_slot=rlb.read_proposals_by_slot(labeling_dir),
        corrections_by_slot=rlb.read_correction_proposals_by_slot(labeling_dir),
        specscout_payloads=payloads,
        definition_versions=rlb.load_definition_versions(rlb.DEFAULT_LABELING_DATASET_DIR, rlb.REPOSITORY_ROOT),
    )
    with open(out / "manual_rows.jsonl", "w", encoding="utf-8", newline="\n") as rows_file:
        for row in rlb.slot_rows(records):
            rows_file.write(json.dumps(row, ensure_ascii=False, default=str) + "\n")

    dataset = dataset_facts(truth_dir)
    write_json(out / "dataset.json", dataset)
    case_ids = {case["benchmark_case_id"] for case in dataset["cases"]}
    max_seconds = arguments.max_review_minutes * 60
    write_json(out / "manual_times.json", {
        "max_review_seconds_per_slot": max_seconds,
        "labeling_dir": labeling_dir.as_posix(),
        "products": manual_times(decisions, case_ids, max_seconds),
    })
    print(f"run {results.run.run_label} ({results.run.dataset_version}): {len(slots.slots)} slots,"
          f" {len(records)} baseline rows -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
