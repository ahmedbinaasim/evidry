"""Fixture: each function exercises one situation. Expected results are in run.py."""


def shipping(total, member):
    """Free for members or from 50."""
    if member or total >= 50:
        return 0
    return 5


def discount(price, percent):  # tested weakly on purpose
    if percent > 100:
        percent = 100
    return price - price * percent / 100


def count_up(n):
    i = 0
    while i < n:
        i += 1
    return i


def label(amount):
    return "€ café " + str(amount * 2)  # non-ASCII before an operator


def withdraw(balance, amount):
    if amount > balance:
        raise ValueError("insufficient funds")
    return balance - amount


class Cart:
    def __init__(self):
        self.items: list = []

    def add(self, price):
        self.items.append(
            price,
        )

    def total(self):
        return sum(self.items)


def unused(x):
    return x > 0
