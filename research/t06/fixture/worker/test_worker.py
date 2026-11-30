from worker import render


def test_render_escapes():
    assert render("<b>") == "<p>&lt;b&gt;</p>"
