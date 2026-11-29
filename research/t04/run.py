"""T04 throwaway experiment. Run with a Python that has pytest and coverage installed."""

import ast
import json
import os
import platform
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import time
import warnings
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from queue import Queue

from plant import plant, spliced_as_intended

HERE = Path(__file__).parent
FIXTURE = HERE / "fixture"
TIMEOUT = 20

# Written by hand before the first run. (function, kind, before, after) -> outcome
EXPECTED = {
    ("shipping", "operator", "member or total >= 50", "(member and total >= 50)"): "caught",
    ("shipping", "negation", "member or total >= 50", "(not (member or total >= 50))"): "caught",
    ("shipping", "comparison", "total >= 50", "(total > 50)"): "caught",
    ("shipping", "constant", "50", "(51)"): "caught",
    ("shipping", "return", "return 0", "return None"): "caught",
    ("shipping", "constant", "0", "(1)"): "caught",
    ("shipping", "return", "return 5", "return None"): "caught",
    ("shipping", "constant", "5", "(6)"): "caught",
    ("discount", "negation", "percent > 100", "(not percent > 100)"): "caught",
    ("discount", "comparison", "percent > 100", "(percent >= 100)"): "survived",
    ("discount", "constant", "100", "(101)", 12): "survived",
    ("discount", "removal", "percent = 100", "pass"): "survived",
    ("discount", "constant", "100", "(101)", 13): "survived",
    ("discount", "return", "return price - price * percent / 100", "return None"): "caught",
    ("discount", "operator", "price - price * percent / 100", "(price + price * percent / 100)"): "caught",
    ("discount", "operator", "price * percent / 100", "(price * percent * 100)"): "caught",
    ("discount", "operator", "price * percent", "(price / percent)"): "caught",
    ("discount", "constant", "100", "(101)", 14): "caught",
    ("count_up", "removal", "i = 0", "pass"): "caught",
    ("count_up", "constant", "0", "(1)"): "survived",  # same result for n >= 1
    ("count_up", "negation", "i < n", "(not i < n)"): "caught",
    ("count_up", "comparison", "i < n", "(i <= n)"): "caught",
    ("count_up", "operator", "i += 1", "i -= 1"): "timeout",
    ("count_up", "removal", "i += 1", "pass"): "timeout",
    ("count_up", "constant", "1", "(2)"): "caught",
    ("count_up", "return", "return i", "return None"): "caught",
    ("label", "return", 'return "€ café " + str(amount * 2)', "return None"): "caught",
    ("label", "constant", '"€ café "', "('')"): "caught",
    ("label", "operator", "amount * 2", "(amount / 2)"): "caught",
    ("label", "constant", "2", "(3)"): "caught",
    ("withdraw", "negation", "amount > balance", "(not amount > balance)"): "caught",
    ("withdraw", "comparison", "amount > balance", "(amount >= balance)"): "survived",
    ("withdraw", "removal", 'raise ValueError("insufficient funds")', "pass"): "caught",
    ("withdraw", "constant", '"insufficient funds"', "('')"): "survived",
    ("withdraw", "return", "return balance - amount", "return None"): "caught",
    ("withdraw", "operator", "balance - amount", "(balance + amount)"): "caught",
    ("Cart.__init__", "removal", "self.items: list = []", "pass"): "caught",
    ("Cart.add", "removal", "self.items.append(price,)", "pass"): "caught",
    ("Cart.total", "return", "return sum(self.items)", "return None"): "caught",
    ("unused", "return", "return x > 0", "return None"): "survived",
    ("unused", "comparison", "x > 0", "(x >= 0)"): "survived",
    ("unused", "constant", "0", "(1)"): "survived",
}


def key_of(bug):
    before = "".join(line.strip() for line in bug.before.splitlines())
    key = (bug.function, bug.kind, before, bug.after)
    return key + (bug.line,) if key + (bug.line,) in EXPECTED else key


def environment(copy, report, extra=None):
    env = dict(os.environ)
    env.update(
        PYTHONPATH=os.pathsep.join([str(copy), str(HERE)]),
        PYTHONDONTWRITEBYTECODE="1",
        PYTHONUTF8="1",
        PYTEST_DISABLE_PLUGIN_AUTOLOAD="1",
        T04_REPORT=str(report),
    )
    env.update(extra or {})
    return env


def run_tests(copy, tests=(), extra=None, command=("-m", "pytest")):
    """Runs pytest in the copy and classifies the result."""
    report = copy / "t04-report.json"
    report.unlink(missing_ok=True)
    args = [sys.executable, *command, "-q", "-x" if tests else "-q", "-p", "no:cacheprovider",
            "-p", "evidry_t04_plugin", *(tests or ["tests"])]
    try:
        subprocess.run(args, cwd=copy, env=environment(copy, report, extra),
                       capture_output=True, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        return "timeout", {}
    if not report.exists():
        return "crash", {}
    data = json.loads(report.read_text(encoding="utf-8"))
    results = data["tests"]
    if data["load_errors"]:
        return "load error", results
    if "failed" in results.values():
        return "caught", results
    if "error" in results.values():
        return "setup error", results
    return "survived", results


def fresh_copy(parent, name):
    copy = Path(parent) / name
    shutil.copytree(FIXTURE, copy, ignore=shutil.ignore_patterns("__pycache__"))
    return copy


def coverage_by_line(parent, core=None):
    """Which tests ran each line of shop.py, from one coverage run."""
    copy = fresh_copy(parent, f"coverage-{core or 'default'}")
    data_file = copy / ".coverage"
    extra = {"T04_COVERAGE": "1", "COVERAGE_FILE": str(data_file)}
    if core:
        extra["COVERAGE_CORE"] = core
    run_tests(copy, extra=extra, command=("-m", "coverage", "run", "-m", "pytest"))
    import coverage

    data = coverage.CoverageData(str(data_file))
    data.read()
    path = next(f for f in data.measured_files() if Path(f).name == "shop.py")
    return {line: sorted(c for c in contexts if c) for line, contexts in data.contexts_by_lineno(path).items()}


def covering(bug, lines):
    return sorted({t for line in range(bug.line, bug.end_line + 1) for t in lines.get(line, [])})


def run_bugs(parent, bugs, workers, selected=None, label=""):
    copies = Queue()
    for i in range(workers):
        copies.put(fresh_copy(parent, f"{label}{i}"))
    original = (FIXTURE / "shop.py").read_bytes()

    def one(item):
        index, bug = item
        tests = selected[index] if selected is not None else ()
        if selected is not None and not tests:
            return "survived", {}, 0.0
        copy = copies.get()
        try:
            (copy / "shop.py").write_bytes(bug.source)
            began = time.perf_counter()
            outcome, results = run_tests(copy, tests)
            return outcome, results, time.perf_counter() - began
        finally:
            (copy / "shop.py").write_bytes(original)
            copies.put(copy)

    began = time.perf_counter()
    with ThreadPoolExecutor(workers) as pool:
        done = list(pool.map(one, enumerate(bugs)))
    return done, time.perf_counter() - began


def check_fixture(parent, source):
    bugs = list(plant(source))
    assert all(spliced_as_intended(b) for b in bugs)
    assert all(len(b.source.splitlines()) == len(source.splitlines()) for b in bugs)
    all_tests, wall_all = run_bugs(parent, bugs, 1, label="all")
    mismatches = []
    seen = set()
    for bug, (outcome, _, _) in zip(bugs, all_tests):
        key = key_of(bug)
        seen.add(key)
        if EXPECTED.get(key) != outcome:
            mismatches.append({"bug": key, "expected": EXPECTED.get(key), "got": outcome})
    mismatches += [{"bug": k, "expected": v, "got": "not planted"} for k, v in EXPECTED.items() if k not in seen]
    return bugs, all_tests, wall_all, mismatches


def stale_bytecode(parent):
    """A same-size change inside one second: does Python run the old compiled file?"""
    copy = Path(parent) / "stale"
    copy.mkdir()
    module = copy / "m.py"
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONDONTWRITEBYTECODE", "PYTHONPYCACHEPREFIX")}

    def value(extra=None):
        out = subprocess.run([sys.executable, "-c", "import m; print(m.f())"], cwd=copy,
                             env={**env, **(extra or {})}, capture_output=True, text=True, check=True)
        return out.stdout.strip()

    module.write_bytes(b"def f():\n    return 1\n")
    stamp = module.stat().st_mtime
    first = value()
    module.write_bytes(b"def f():\n    return 2\n")
    os.utime(module, (stamp, stamp))
    results = {
        "before": first,
        "after change, default": value(),
        "after change, DONTWRITEBYTECODE only": value({"PYTHONDONTWRITEBYTECODE": "1"}),
    }
    shutil.rmtree(copy / "__pycache__")
    results["after change, __pycache__ removed"] = value({"PYTHONDONTWRITEBYTECODE": "1"})
    return results


def wrong_module(parent):
    """src layout with the original installed in editable mode: a broken copy still passes."""
    copy = fresh_copy(parent, "wrong")
    (copy / "src").mkdir()
    (copy / "shop.py").rename(copy / "src" / "shop.py")
    (copy / "src" / "shop.py").write_text("raise RuntimeError('canary')\n", encoding="utf-8")
    # Stands in for an editable install, which adds the original's folder to sys.path.
    installed, _ = run_tests(copy, extra={"PYTHONPATH": os.pathsep.join([str(HERE), str(FIXTURE)])})
    paths = [str(copy / "src"), str(HERE), str(FIXTURE)]
    copy_first, _ = run_tests(copy, extra={"PYTHONPATH": os.pathsep.join(paths)})
    return {"canary, original installed": installed, "canary, copy's src put first": copy_first}


def encodings():
    body = "def f(a):\r\n\tname = 'é'; return a + 1 if a>0 else-1\r\n"
    cases = {
        "CRLF and tabs": body.encode("utf-8"),
        "BOM": body.encode("utf-8-sig"),
        "latin-1 cookie": ("# -*- coding: latin-1 -*-\r\n" + body).encode("latin-1"),
    }
    results = {}
    for name, raw in cases.items():
        bugs = list(plant(raw))
        ok = all(
            spliced_as_intended(b)
            and b.source.count(b"\r\n") == raw.count(b"\r\n")
            and b.source.startswith(raw[:3])
            for b in bugs
        )
        results[name] = {"bugs": len(bugs), "ok": ok}
    return results


def corpus(max_files=250, per_file=25):
    """Plant into real code (the standard library) and check every result."""
    root = Path(sysconfig.get_paths()["stdlib"])
    files = sorted(p for p in root.rglob("*.py")
                   if not {"test", "tests", "site-packages", "idle_test"} & set(p.relative_to(root).parts))
    step = max(1, len(files) // max_files)
    totals = {"files": 0, "bugs checked": 0, "do not compile": 0, "wrong splice": 0, "line count changed": 0}
    kinds, examples, dropped = {}, [], []
    planting = 0
    for path in files[::step][:max_files]:
        raw = path.read_bytes()
        if len(raw) > 60_000:
            continue
        began = time.perf_counter()
        generator = plant(raw, dropped=dropped)
        bugs = []
        for bug in generator:
            bugs.append(bug)
            if len(bugs) == per_file:
                break
        planting += time.perf_counter() - began
        totals["files"] += 1
        lines = len(raw.splitlines())
        for bug in bugs:
            totals["bugs checked"] += 1
            kinds[bug.kind] = kinds.get(bug.kind, 0) + 1
            problem = None
            try:
                compile(bug.source, str(path), "exec")
                if not spliced_as_intended(bug):
                    problem = "wrong splice"
                elif len(bug.source.splitlines()) != lines:
                    problem = "line count changed"
            except SyntaxError:
                problem = "do not compile"
            if problem:
                totals[problem] += 1
                if len(examples) < 10:
                    examples.append(f"{problem}: {path.name}:{bug.line} {bug.before!r} -> {bug.after!r}")
    totals["ms to plant one bug"] = round(1000 * planting / max(1, totals["bugs checked"]), 2)
    return {**totals, "dropped, did not compile": len(dropped), "dropped examples": dropped[:3],
            "by kind": kinds, "examples": examples}


def speed(parent, bugs, outcomes, lines):
    """Time per planted bug, with a start-up baseline and parallel runs."""
    copy = fresh_copy(parent, "baseline")
    times = []
    for _ in range(5):
        began = time.perf_counter()
        run_tests(copy)
        times.append(time.perf_counter() - began)
    results = {"one unmutated run, seconds (median of 5)": round(sorted(times)[2], 3)}
    bugs = [b for b, o in zip(bugs, outcomes) if o != "timeout"]  # a timeout costs the limit
    selected = [covering(b, lines) for b in bugs]
    results["bugs timed"] = len(bugs)
    for workers in sorted({1, 2, 4, os.cpu_count() or 1}):
        done, wall = run_bugs(parent, bugs, workers, selected, label=f"w{workers}-")
        finished = [t for outcome, _, t in done if t]
        results[f"{workers} workers"] = {
            "wall seconds": round(wall, 2),
            "seconds each run took": round(sum(finished) / len(finished), 3),
        }
    return results


def main():
    warnings.simplefilter("ignore", SyntaxWarning)
    source = (FIXTURE / "shop.py").read_bytes()
    with tempfile.TemporaryDirectory(prefix="evidry-t04-") as parent:
        TMP = Path(parent)
        bugs, all_tests, wall_all, mismatches = check_fixture(TMP, source)

        lines = coverage_by_line(TMP)
        cores = {"default": lines}
        if sys.version_info >= (3, 14):
            cores["ctrace"] = coverage_by_line(TMP, "ctrace")
            lines = cores["ctrace"]
        selected = [covering(b, lines) for b in bugs]
        picked, _ = run_bugs(TMP, bugs, 1, selected, label="sel")
        selection_differs = []
        for bug, tests, (full, results, _), (short, _, _) in zip(bugs, selected, all_tests, picked):
            failing = {t for t, r in results.items() if r == "failed"}
            if full != short or not failing <= set(tests):
                selection_differs.append({"bug": key_of(bug), "all tests": full, "covering only": short})

        report = {
            "system": f"{platform.system()} {platform.release()}",
            "python": platform.python_version(),
            "cpus": os.cpu_count(),
            "fixture": {
                "bugs": len(bugs),
                "outcomes": {o: sum(1 for r in all_tests if r[0] == o) for o in sorted({r[0] for r in all_tests})},
                "mismatches with hand expectations": mismatches,
                "differences when only covering tests run": selection_differs,
                "wall seconds, all tests, 1 worker": round(wall_all, 2),
            },
            "coverage": {
                name: {"lines with a test": sum(1 for v in value.values() if v),
                       "same as chosen": value == lines}
                for name, value in cores.items()
            },
            "stale bytecode": stale_bytecode(TMP),
            "wrong module": wrong_module(TMP),
            "encodings": encodings(),
            "standard library": corpus(),
            "speed": speed(TMP, bugs, [r[0] for r in all_tests], lines),
        }

    name = f"{platform.system().lower()}-py{sys.version_info[0]}.{sys.version_info[1]}"
    out = HERE / "results" / f"{name}.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(out.read_text(encoding="utf-8"))
    if mismatches or selection_differs:
        sys.exit(1)


if __name__ == "__main__":
    main()
