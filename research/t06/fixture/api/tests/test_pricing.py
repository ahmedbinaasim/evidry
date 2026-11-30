from api.pricing import total


def test_total():
    assert total([{"price": 5, "quantity": 3}, {"price": "2", "quantity": 1}]) == 17
