# Proves what library-py.yaml claims. Copied into a copy of the project to run; never part of it.
from datetime import date

from library.loans import can_borrow, due_date, late_fee


def test_loan_length():
    assert due_date(date(2027, 3, 1)) == date(2027, 3, 22)


def test_loan_limit():
    assert can_borrow(4, 0)
    assert not can_borrow(5, 0)


def test_owing():
    assert can_borrow(0, 999)
    assert not can_borrow(0, 1000)


def test_late_fee():
    due = date(2027, 3, 1)
    assert late_fee(due, date(2027, 2, 27), 5000) == 0
    assert late_fee(due, due, 5000) == 0
    assert late_fee(due, date(2027, 3, 4), 5000) == 75


def test_fee_cap():
    assert late_fee(date(2027, 3, 1), date(2027, 6, 1), 500) <= 500
