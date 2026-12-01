import random
from datetime import date, timedelta

LOAN_DAYS = 21
MAX_LOANS = 5
FEE_PER_DAY = 25
BLOCK_AT = 1000
MAX_RENEWALS = 1


def due_date(borrowed: date) -> date:
    return borrowed + timedelta(days=LOAN_DAYS)


def can_borrow(on_loan: int, owed: int) -> bool:
    return on_loan <= MAX_LOANS and owed < BLOCK_AT


def late_fee(due: date, returned: date, price: int) -> int:
    late = (returned - due).days
    if late <= 0:
        return 0
    return late * FEE_PER_DAY


def renew(due: date, renewals: int) -> date:
    if renewals >= MAX_RENEWALS:
        raise ValueError("no more renewals")
    return due + timedelta(days=LOAN_DAYS)


def shelf_label(title: str, copy: int) -> str:
    return f"{title.upper()} #{copy}"


def queue_number() -> int:
    return random.randrange(1000)
