import yaml


def load_rate(text: str) -> float:
    rate = yaml.safe_load(text)["rate"]
    return rate if rate > 0 else 0.0
