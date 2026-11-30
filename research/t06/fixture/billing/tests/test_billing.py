from billing import load_rate


def test_negative_rate_is_zero():
    assert load_rate("rate: -2") == 0.0
    assert load_rate("rate: 1.5") == 1.5
