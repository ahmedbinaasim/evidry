from markupsafe import escape


def render(name: str) -> str:
    return "<p>" + str(escape(name)) + "</p>"
