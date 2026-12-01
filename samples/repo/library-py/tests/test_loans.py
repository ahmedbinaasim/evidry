from datetime import date

from library.loans import late_fee, queue_number, renew, shelf_label


def test_charges_for_each_late_day():
    assert late_fee(date(2027, 3, 1), date(2027, 3, 5), 2000) == 100


def test_renews_a_loan():
    assert renew(date(2027, 3, 1), 0) is not None


def test_queue_number_is_even():
    assert queue_number() % 2 == 0


def test_labels_a_copy():
    assert shelf_label("Emma", 2) == "Emma #2"
