from pydantic import BaseModel


class Line(BaseModel):
    price: int
    quantity: int


def total(lines: list[dict]) -> int:
    parsed = [Line.model_validate(line) for line in lines]
    return sum(line.price * line.quantity for line in parsed)
