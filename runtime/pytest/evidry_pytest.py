"""Copied into the project's temporary copy and loaded into pytest with `-p evidry_pytest`.

It records what happened to each test and test file in result.json beside itself, and, when
EVIDRY_COVERAGE is set, which lines of the project ran. It uses only the standard library
and, for coverage, coverage.py.
"""

import json
import os
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
CWD = Path.cwd()
OMIT = ["*/test_*.py", "*/*_test.py", "*/conftest.py", "*/tests/*", "*/.evidry-pytest/*"]

phases = {}
load_errors = []
coverage_data = None
collector = None


def relative(path):
    """A path as the project folder sees it, with forward slashes."""
    return os.path.relpath(path, CWD).replace("\\", "/")


def identify(config, nodeid):
    """(file, id) of a pytest node id, with the file relative to the project folder."""
    file, _, rest = nodeid.partition("::")
    file = relative(config.rootpath / file)
    return file, file + ("::" + rest if rest else "")


def pytest_configure(config):
    global collector
    if not os.environ.get("EVIDRY_COVERAGE"):
        return
    try:
        import coverage
    except ImportError:
        return
    collector = coverage.Coverage(data_file=None, config_file=False, source=[str(CWD)], omit=OMIT)
    collector.start()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    if call.excinfo is not None:
        error = call.excinfo.value
        # A failed expectation, as opposed to something else being raised.
        report.evidry_assertion = isinstance(error, (AssertionError, pytest.fail.Exception))
        report.evidry_message = call.excinfo.exconly()[:4000]


def pytest_collectreport(report):
    if report.failed:
        load_errors.append({"nodeid": report.nodeid, "message": str(report.longrepr)[-4000:]})


def pytest_runtest_logreport(report):
    phases.setdefault(report.nodeid, {})[report.when] = report


def decide(recorded):
    """(outcome, failure) for one test from what happened in each of its phases."""
    setup, call, teardown = (recorded.get(name) for name in ("setup", "call", "teardown"))

    def failure(report):
        message = getattr(report, "evidry_message", None) or str(report.longrepr)[-4000:]
        return {"message": message, "assertion": bool(getattr(report, "evidry_assertion", False))}

    if setup is not None and setup.failed:
        return "error", failure(setup)
    if setup is not None and setup.skipped:
        return "skipped", None
    if call is None:
        return "skipped", None
    if call.failed:
        details = failure(call)
        # What the pytest-timeout plugin says, if the project uses it.
        if details["message"].startswith("Failed: Timeout >"):
            return "timeout", details
        return "failed", details
    if call.skipped:
        return "skipped", None  # also an expected failure that did fail
    # The body passed. A teardown that failed says nothing about the code.
    if teardown is not None and teardown.failed:
        return "error", failure(teardown)
    return "passed", None


def pytest_sessionfinish(session):
    global coverage_data
    tests = []
    for nodeid, recorded in phases.items():
        file, test_id = identify(session.config, nodeid)
        outcome, details = decide(recorded)
        entry = {"id": test_id, "file": file, "name": nodeid.split("::")[-1], "outcome": outcome}
        if details:
            entry["failure"] = details
        tests.append(entry)

    errors = [
        {"file": identify(session.config, item["nodeid"])[0], "message": item["message"]}
        for item in load_errors
    ]

    coverage = None
    if collector is not None:
        collector.stop()
        coverage = {}
        for filename in collector.get_data().measured_files():
            _, executable, _, missing, _ = collector.analysis2(filename)
            lines = set(executable) - set(missing)
            coverage[relative(filename)] = {
                "covered": sorted(lines),
                "missed": sorted(set(missing)),
            }

    result = {"cwd": str(CWD), "exitstatus": int(session.exitstatus), "tests": tests,
              "loadErrors": errors, "coverage": coverage}
    (HERE / "result.json").write_text(json.dumps(result), encoding="utf-8")
