"""Write the benchmark page's numbers and its raw data CSV from a benchmark export.

    python _tools/make_benchmark.py <export folder>

The export folder comes from `_tools/export_benchmark.py`, run inside the SpecScout_API repo
(see there). This script needs only the standard library. It writes:

- `_build/benchmark.json`: every number the page /benchmark (`benchmark.html`,
  `en/benchmark.html`) shows, unformatted; `benchmark_context` in `_build/build.py` formats
  them per language;
- `downloads/specscout-benchmark.csv`: one row per spec of the test set with the reference,
  SpecScout's values, confidence and sources, the first manual answer and the grade of both.
  The products of `CSV_EXCLUDED_CATEGORIES` are left out of it completely (a customer's
  products, never shown on the site; until 29 Nov 2026 they appeared anonymised); the page's
  numbers still count them.

The comparison with manual research uses the specs both answered ("two-way": every spec
with a first manual answer). Confidence bands, AUROC and the calibration error come from
the server's grade of the whole run (every value with a confidence).

A new run: export it, rerun this script, then read the page in both languages: the text
around the numbers (who is ahead, "three in four", the empty product) is written by hand.
The script prints the facts to check.
"""

from __future__ import annotations

import csv
import io
import json
import statistics
import sys
from collections import Counter, defaultdict
from fractions import Fraction
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PAGE_DATA = REPO / "_build" / "benchmark.json"
CSV_FILE = REPO / "downloads" / "specscout-benchmark.csv"

# Facts the export does not carry.
FACTS = {
    # Time per product: run a7ddd5b7 of 24 Nov 2026 on the same products (report
    # SpecScout_API reports/2026-11-27_specscout_vs_manual_research.md): mean 18.5 s, 95 % within 29 s.
    "timing_run": "a7ddd5b7-96ce-4562-b3cc-94599756886f",
    "timing_date": "2026-11-24",
    "specscout_seconds": 18.5,
    "specscout_p95_seconds": 29,
    # Products searched at the same time for "100 products" (batch search runs up to 4).
    "parallel": 3,
    # Where SpecScout returned another value and only manual research was right (59 slots),
    # 54 were rechecked: 20 in the labelling history, 34 in SpecScout_API
    # reports/2026-11-10_v4_beta_grading_handover/mismatch_checks.jsonl (counted 29 Nov 2026).
    "rechecked": 54,
    "recheck_cases": 59,
}

# A customer's products: counted in the page's numbers, but left out of the CSV completely
# (decided 29 Nov 2026; before, they appeared there anonymised as "Camera A/B").
CSV_EXCLUDED_CATEGORIES = {"Fullframe Mirrorless Camera Body"}

FOUND = {"correct", "extra_values", "missing_values"}
RETURNED_AGAINST_VALUE = FOUND | {"partial_overlap", "no_overlap"}
RETURNED_AGAINST_LABEL = RETURNED_AGAINST_VALUE | {"fabricated"}
DOCUMENTED = RETURNED_AGAINST_VALUE | {"missed"}
ALL_WRONG = {"no_overlap", "fabricated"}
EXACT = {"correct", "not_applicable", "correct_abstain"}

# The page's confidence table merges the server's bands below 0.80.
BANDS = [(0.97, 1.0), (0.95, 0.97), (0.9, 0.95), (0.85, 0.9), (0.8, 0.85), (0.7, 0.8), (0.0, 0.7)]

KINDS = ["number", "tuple", "yes_no", "text"]
# The CSV's "data type" column: the spec definition's instance, named in full.
DATA_TYPES = {"int": "integer", "float": "float", "str": "string", "bool": "boolean"}

# Public names of the grades (the grader's own names stay internal).
GRADES = {
    "correct": "right",
    "extra_values": "right, plus wrong extra values",
    "missing_values": "right, but values missing",
    "partial_overlap": "partly right",
    "no_overlap": "wrong",
    "missed": "not found",
    "fabricated": "value, although the spec does not apply",
    "not_applicable": "right: does not apply",
    "correct_abstain": "right: not documented",
    "unverifiable": "value where none is documented (not graded)",
}
STATES = {"documented": "documented", "undocumented": "not documented", "not_applicable": "does not apply"}
DIFFICULTY = {"easy": "easy", "ordinary": "ordinary", "hard": "hard"}


def share(numerator: int, denominator: int) -> float | None:
    return numerator / denominator if denominator else None


def grade(verdicts: list[str]) -> dict:
    """The four comparison measures over one list of verdicts, with their counts."""
    counts = Counter(verdicts)
    count = lambda group: sum(counts[verdict] for verdict in group)  # noqa: E731
    return {
        "found": share(count(FOUND), count(DOCUMENTED)),
        "found_n": count(FOUND),
        "documented_n": count(DOCUMENTED),
        "precision": share(counts["correct"], count(RETURNED_AGAINST_LABEL)),
        "right_n": counts["correct"],
        "answered_n": count(RETURNED_AGAINST_LABEL),
        "all_wrong": share(count(ALL_WRONG), count(RETURNED_AGAINST_LABEL)),
        "all_wrong_n": count(ALL_WRONG),
        "exact": share(count(EXACT), len(verdicts)),
        "exact_n": count(EXACT),
        "slots": len(verdicts),
    }


def percentile(values: list[float], percent: float) -> float:
    """numpy.percentile's default (linear), as the server computes product_found_rate_p10."""
    ordered = sorted(values)
    position = (len(ordered) - 1) * percent / 100
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower)


def product_p10(rows: list[dict], key: str) -> float:
    by_product = defaultdict(list)
    for row in rows:
        by_product[row["slot_key"].split("::")[0]].append(row[key])
    rates = [rate for verdicts in by_product.values() if (rate := grade(verdicts)["found"]) is not None]
    return percentile(rates, 10)


def judged_values(kept: int, precision: float) -> tuple[int, int]:
    """(right, judged) behind a band's value_precision: the server sends only the ratio, over the
    judged values (kept values minus those of ungraded slots). The largest judged count up to
    kept that gives exactly this ratio."""
    fraction = Fraction(precision).limit_denominator(kept)
    if abs(float(fraction) - precision) > 1e-9:
        raise SystemExit(f"band precision {precision} is no ratio of at most {kept} values")
    multiple = kept // fraction.denominator
    return fraction.numerator * multiple, fraction.denominator * multiple


def confidence(run: dict) -> dict:
    rows = run["confidence_bands"]["rows"]
    if run["confidence_bands"]["mode"] != "band":
        raise SystemExit("run.json: confidence bands must be per band (mode band)")
    total = sum(row["kept_values"] for row in rows)
    bands = []
    for lower, upper in BANDS:
        members = [row for row in rows if row["lower"] >= lower - 1e-9 and row["upper"] <= upper + 1e-9]
        if not members:
            raise SystemExit(f"no server band inside {lower}-{upper}")
        right = judged = kept = 0
        confidence_sum = 0.0
        for row in members:
            row_right, row_judged = judged_values(row["kept_values"], row["metrics"]["value_precision"]["micro"])
            right += row_right
            judged += row_judged
            kept += row["kept_values"]
            confidence_sum += row["mean_confidence"] * row_judged
        bands.append({
            "lower": lower, "upper": upper, "values": kept, "value_share": kept / total,
            "mean_confidence": confidence_sum / judged, "right": right / judged, "judged": judged,
        })
    if sum(band["values"] for band in bands) != total:
        raise SystemExit("the page's bands do not cover every server band")
    metrics = run["run"]["metrics"]
    return {
        "bands": bands,
        "values": total,
        "auroc": metrics["confidence_auroc"]["micro"],
        "calibration_error": metrics["calibration_error"]["micro"],
    }


def load(folder: Path) -> tuple[dict, dict, list[dict], dict, dict]:
    read = lambda name: json.loads((folder / name).read_text(encoding="utf-8"))  # noqa: E731
    rows = [json.loads(line) for line in (folder / "manual_rows.jsonl").read_text(encoding="utf-8").splitlines() if line]
    return read("run.json"), read("slots.json"), rows, read("manual_times.json"), read("dataset.json")


def page_data(run: dict, slots: dict, rows: list[dict], times: dict, dataset: dict) -> dict:
    cases = {case["benchmark_case_id"]: case for case in dataset["cases"]}
    if run["run"]["run_id"] != slots["run"]["run_id"]:
        raise SystemExit("run.json and slots.json are from different runs")
    if len(rows) != len(slots["slots"]):
        raise SystemExit(f"{len(rows)} baseline rows but {len(slots['slots'])} slots")
    two_way = [row for row in rows if row["human_verdict"] is not None]
    products = {row["slot_key"].split("::")[0] for row in two_way}

    def compare(selected: list[dict]) -> dict:
        return {
            "specscout": grade([row["specscout_verdict"] for row in selected]),
            "manual": grade([row["human_verdict"] for row in selected]),
        }

    options = {
        (category, name): spec["has_options"]
        for category, specs in dataset["specs"].items()
        for name, spec in specs.items()
    }
    text_rows = [row for row in two_way if row["spec_kind"] == "text"]
    categories = []
    for category in sorted({row["category"] for row in two_way}):
        result = compare([row for row in two_way if row["category"] == category])
        ss, manual = round(result["specscout"]["precision"], 3), round(result["manual"]["precision"], 3)
        categories.append({"category": category, "specscout": result["specscout"]["precision"],
                           "manual": result["manual"]["precision"],
                           "lead": "ahead" if ss > manual else "level" if ss == manual else "behind"})
    leads = Counter(category["lead"] for category in categories)

    # Products SpecScout returned no value for at all.
    returned = defaultdict(int)
    for slot in slots["slots"]:
        returned[slot["benchmark_case_id"]] += len(slot["returned_values"])
    empty = [{"category": cases[case_id]["category_name"], "difficulty": cases[case_id]["difficulty"]}
             for case_id, count in sorted(returned.items()) if count == 0]

    minutes = [product["seconds"] / 60 for product in times["products"].values()]
    if len(minutes) != len(cases):
        raise SystemExit(f"manual times for {len(minutes)} of {len(cases)} products")
    per_product = Counter(row["slot_key"].split("::")[0] for row in rows)
    change = Counter(row["first_to_final_change"] for row in two_way)
    action = Counter(row["human_action"] for row in two_way)
    measured = run["run"]["ended_at"][:10]
    return {
        "run": {
            "id": run["run"]["run_id"],
            "label": run["run"]["run_label"],
            "dataset": run["run"]["dataset_version"],
            "commit": run["run"]["server_git_sha"],
            "measured": measured,
        },
        "timing": {
            "run": FACTS["timing_run"],
            "date": FACTS["timing_date"],
            "specscout_seconds": FACTS["specscout_seconds"],
            "specscout_p95_seconds": FACTS["specscout_p95_seconds"],
            "parallel": FACTS["parallel"],
            "specscout_100_minutes": 100 * FACTS["specscout_seconds"] / FACTS["parallel"] / 60,
            "manual_minutes": statistics.mean(minutes),
            "manual_median_minutes": statistics.median(minutes),
            "manual_100_hours": 100 * statistics.mean(minutes) / 60,
            "max_review_minutes": times["max_review_seconds_per_slot"] / 60,
        },
        "test_set": {
            "products": len(cases),
            "brands": len({case["brand"] for case in cases.values()}),
            "categories": len({case["category_name"] for case in cases.values()}),
            "difficulty": dict(Counter(case["difficulty"] for case in cases.values())),
            "specs": len(rows),
            "specs_per_product": len(rows) / len(per_product),
            "specs_per_product_min": min(per_product.values()),
            "specs_per_product_max": max(per_product.values()),
            "kinds": {kind: sum(row["spec_kind"] == kind for row in rows) for kind in KINDS},
            "states": {state: sum(row["final_state"] == state for row in rows) for state in STATES},
        },
        "csv": {
            "products": sum(case["category_name"] not in CSV_EXCLUDED_CATEGORIES for case in cases.values()),
            "specs": sum(cases[row["slot_key"].split("::")[0]]["category_name"] not in CSV_EXCLUDED_CATEGORIES for row in rows),
        },
        "compare": {"slots": len(two_way), "products": len(products), **compare(two_way)},
        "kinds": [{"kind": kind, **compare([row for row in two_way if row["spec_kind"] == kind])} for kind in KINDS],
        "options": {
            "with": compare([row for row in text_rows if options.get((row["category"], row["spec"]))]),
            "without": compare([row for row in text_rows if not options.get((row["category"], row["spec"]))]),
        },
        "categories": {"ahead": leads["ahead"], "level": leads["level"], "behind": leads["behind"],
                       "total": len(categories), "rows": categories},
        "desktop": compare([row for row in two_way if row["category"] == "Desktop"]),
        "p10": {"specscout": product_p10(two_way, "specscout_verdict"), "manual": product_p10(two_way, "human_verdict"),
                "specscout_server": run["run"]["metrics"]["product_found_rate_p10"]["micro"]},
        "empty_products": empty,
        "confidence": confidence(run),
        "reference": {
            "first_answers": len(two_way),
            "corrected": change["value"] + change["state"],
            "alternates_added": change["alternates_only"],
            "accepted": action["accepted"],
        },
        "fairness": {"rechecked": FACTS["rechecked"], "cases": FACTS["recheck_cases"]},
    }


def text_of(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, (list, dict)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def manual_answer(row: dict) -> str:
    if row["human_verdict"] is None:
        return ""
    if row["human_value"] is not None:
        return text_of(row["human_value"])
    if row["human_action"] == "not_applicable" or (row["human_action"] != "undocumented" and row["human_verdict"] == "not_applicable"):
        return "(does not apply)"
    return "(not documented)"


def data_type(instance: str, spec_kind: str) -> str:
    """The spec's data type as the CSV names it: the backend's instance (int, float, str,
    bool) in full, as a tuple when the spec has sub-values (dimensions, ranges)."""
    name = DATA_TYPES[instance]
    return f"{name} tuple" if spec_kind == "tuple" else name


def csv_text(slots: dict, rows: list[dict], dataset: dict) -> str:
    cases = {case["benchmark_case_id"]: case for case in dataset["cases"]}
    golden = {(label["benchmark_case_id"], label["spec_name"].strip().lower()): label for label in dataset["golden"]}
    by_key = {row["slot_key"]: row for row in rows}
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow([
        "product", "brand", "category", "difficulty", "spec", "data type",
        "reference", "reference value", "reference unit", "reference other accepted values",
        "SpecScout values", "SpecScout units", "SpecScout confidence", "SpecScout sources", "SpecScout grade",
        "manual research value", "manual research grade",
    ])
    kept = [slot for slot in slots["slots"] if cases[slot["benchmark_case_id"]]["category_name"] not in CSV_EXCLUDED_CATEGORIES]
    ordered = sorted(kept, key=lambda slot: (cases[slot["benchmark_case_id"]]["benchmark_index"], slot["spec_name"].lower()))
    for slot in ordered:
        case_id = slot["benchmark_case_id"]
        case = cases[case_id]
        key = f"{case_id}::{slot['spec_name'].strip().lower()}"
        row = by_key[key]
        label = golden[(case_id, slot["spec_name"].strip().lower())]
        values = slot["returned_values"]
        writer.writerow([
            case["product_name"],
            case["brand"],
            case["category_name"],
            DIFFICULTY[case["difficulty"]],
            slot["spec_name"],
            data_type(slot["spec_instance"], row["spec_kind"]),
            STATES[row["final_state"]],
            text_of(label["value"]) if row["final_state"] == "documented" else "",
            (label["unit"] or "") if row["final_state"] == "documented" else "",
            " | ".join(text_of(alternate) for alternate in label["accepted_alternates"]),
            " | ".join(text_of(value["value"]) for value in values),
            " | ".join(value["unit"] or "" for value in values) if any(value["unit"] for value in values) else "",
            " | ".join("" if value["confidence"] is None else f"{value['confidence']:.4f}" for value in values),
            " | ".join(" ".join(value["sources"]) for value in values),
            GRADES[row["specscout_verdict"]],
            manual_answer(row),
            GRADES[row["human_verdict"]] if row["human_verdict"] else "",
        ])
    return out.getvalue()


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    run, slots, rows, times, dataset = load(Path(sys.argv[1]))
    data = page_data(run, slots, rows, times, dataset)
    PAGE_DATA.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    CSV_FILE.write_bytes(csv_text(slots, rows, dataset).encode("utf-8-sig"))
    compare, kinds = data["compare"], data["kinds"]
    print(f"Wrote {PAGE_DATA.relative_to(REPO).as_posix()} and {CSV_FILE.relative_to(REPO).as_posix()}"
          f" (run {data['run']['label']}, {data['run']['measured']}, {compare['slots']} specs both answered).")
    print("Check the hand-written text against these:")
    for name in ("found", "precision", "all_wrong", "exact"):
        print(f"  {name:10} SpecScout {compare['specscout'][name]:.3f}  manual {compare['manual'][name]:.3f}")
    for kind in kinds:
        print(f"  {kind['kind']:10} right when answering: SpecScout {kind['specscout']['precision']:.3f}  manual {kind['manual']['precision']:.3f}")
    categories = data["categories"]
    print(f"  categories: ahead {categories['ahead']}, level {categories['level']}, behind {categories['behind']} of {categories['total']}")
    print(f"  products without any value: {data['empty_products']}")
    print(f"  accepted AI suggestions: {data['reference']['accepted']} of {data['reference']['first_answers']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
