import pytest

from shop import Cart, count_up, discount, label, shipping, withdraw


def test_shipping():
    assert shipping(10, False) == 5
    assert shipping(50, False) == 0
    assert shipping(10, True) == 0


def test_discount():
    assert discount(200, 10) == 180


def test_count_up():
    assert count_up(3) == 3


def test_label():
    assert label(3) == "€ café 6"


def test_withdraw():
    assert withdraw(10, 3) == 7
    with pytest.raises(ValueError):
        withdraw(1, 2)


def test_cart():
    cart = Cart()
    cart.add(2)
    cart.add(3)
    assert cart.total() == 5
