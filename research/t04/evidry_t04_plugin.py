"""pytest plugin: writes what happened to T04_REPORT, and names coverage contexts per test."""

import json
import os

import pytest

tests = {}
load_errors = []


def pytest_collectreport(report):
    if report.failed:
        load_errors.append(report.nodeid)


def pytest_runtest_logreport(report):
    tests.setdefault(report.nodeid, "passed")
    # Only a failure in the test body counts as catching a bug.
    if report.failed and tests[report.nodeid] != "failed":
        tests[report.nodeid] = "failed" if report.when == "call" else "error"


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_protocol(item):
    if os.environ.get("T04_COVERAGE"):
        import coverage

        coverage.Coverage.current().switch_context(item.nodeid)
    yield


def pytest_sessionfinish(session):
    with open(os.environ["T04_REPORT"], "w", encoding="utf-8") as handle:
        json.dump({"tests": tests, "load_errors": load_errors}, handle)
