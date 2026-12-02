"""Plants bugs in Python functions (spec section 7, ADR 0002).

Run in the project's copy, through the safe runner:  python evidry_plant.py request.json

request.json:  {"out": "folder", "limit": 20, "files": {"path.py": [{"startLine": 12}, ...]}}
Writes folder/mutants.json and, for each bug, the whole changed file as folder/<n>.mutant.

Each bug rewrites only the bytes of one syntax node and keeps the line count, so comments,
formatting and line numbers stay put. Nothing here runs the code that is changed.
"""

import ast
import io
import json
import re
import sys
import tokenize
from dataclasses import dataclass
from pathlib import Path

COMPARE = {
    ast.Lt: ast.LtE, ast.LtE: ast.Lt, ast.Gt: ast.GtE, ast.GtE: ast.Gt,
    ast.Eq: ast.NotEq, ast.NotEq: ast.Eq, ast.Is: ast.IsNot, ast.IsNot: ast.Is,
    ast.In: ast.NotIn, ast.NotIn: ast.In,
}
ARITHMETIC = {
    ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult,
    ast.FloorDiv: ast.Mult, ast.Mod: ast.Mult, ast.Pow: ast.Mult,
}
REMOVABLE = (ast.Expr, ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Raise, ast.Break, ast.Continue)


@dataclass
class Bug:
    kind: str
    function: str
    line: int
    end_line: int
    column: int  # 1-based, in characters
    end_column: int
    before: str
    after: str
    source: bytes  # the whole changed file, in its original encoding


def _text(node):
    return isinstance(node, ast.JoinedStr) or (isinstance(node, ast.Constant) and isinstance(node.value, str))


def _changes(node, docstrings):
    """Yields (kind, replacement node) for one node."""
    if isinstance(node, ast.Compare):
        for i, op in enumerate(node.ops):
            ops = list(node.ops)
            ops[i] = COMPARE[type(op)]()
            yield "comparison", ast.Compare(node.left, ops, node.comparators)
    elif isinstance(node, ast.BoolOp):
        other = ast.Or() if isinstance(node.op, ast.And) else ast.And()
        yield "operator", ast.BoolOp(other, node.values)
    elif isinstance(node, ast.BinOp) and type(node.op) in ARITHMETIC:
        # Swapping an operator on text only raises TypeError, which any test would "catch".
        if not (_text(node.left) or _text(node.right)):
            yield "operator", ast.BinOp(node.left, ARITHMETIC[type(node.op)](), node.right)
    elif isinstance(node, ast.AugAssign) and type(node.op) in ARITHMETIC:
        if not _text(node.value):
            yield "operator", ast.AugAssign(node.target, ARITHMETIC[type(node.op)](), node.value)
    elif isinstance(node, ast.Constant) and node not in docstrings:
        value = node.value
        if isinstance(value, bool):
            yield "constant", ast.Constant(not value)
        elif isinstance(value, (int, float)):
            if value + 1 != value:
                yield "constant", ast.Constant(value + 1)
        elif isinstance(value, str):
            yield "constant", ast.Constant("" if value else "x")
    elif isinstance(node, ast.Return) and node.value is not None:
        if not (isinstance(node.value, ast.Constant) and node.value.value is None):
            yield "return", ast.Return(ast.Constant(None))


def _children(node):
    """Child nodes that are safe to change: no annotations, signatures, f-strings or patterns."""
    for field, value in ast.iter_fields(node):
        if field in ("annotation", "returns", "args", "decorator_list", "type_params", "pattern"):
            if not isinstance(node, ast.Call):
                continue
        for child in value if isinstance(value, list) else [value]:
            if isinstance(child, ast.AST) and not isinstance(child, (ast.JoinedStr, ast.pattern)):
                if type(child).__name__ not in ("TemplateStr", "Interpolation"):
                    yield child


def _walk(node, docstrings):
    """Yields (node to replace, kind, replacement node) inside one function body."""
    for kind, new in _changes(node, docstrings):
        yield node, kind, new
    if isinstance(node, (ast.If, ast.While, ast.IfExp)):
        yield node.test, "negation", ast.UnaryOp(ast.Not(), node.test)
    if isinstance(node, ast.comprehension):
        for test in node.ifs:
            yield test, "negation", ast.UnaryOp(ast.Not(), test)
    if isinstance(node, REMOVABLE) and node not in docstrings:
        if not (isinstance(node, ast.AnnAssign) and node.value is None):
            yield node, "removal", ast.Pass()
    for child in _children(node):
        yield from _walk(child, docstrings)


def functions(tree):
    """Outermost functions and methods, with dotted names."""

    def visit(node, prefix):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                yield prefix + child.name, child
            elif isinstance(child, ast.ClassDef):
                yield from visit(child, prefix + child.name + ".")
            else:
                yield from visit(child, prefix)

    yield from visit(tree, "")


def plant(raw, lines=None, cap=20, dropped=None):
    """Yields every bug for the file, at most `cap` per function, spread across kinds.

    `lines` limits the functions to those that start on one of the given lines.
    """
    encoding, _ = tokenize.detect_encoding(io.BytesIO(raw).readline)
    text = raw.decode(encoding)  # utf-8-sig drops the BOM; it is added back on encode
    data = text.encode("utf-8")  # ast column offsets count UTF-8 bytes
    starts = [0]
    for line in data.splitlines(keepends=True):
        starts.append(starts[-1] + len(line))
    tree = ast.parse(text)
    docstrings = {
        stmt
        for node in ast.walk(tree)
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))
        for first in node.body[:1]
        if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str)
        for stmt in (first, first.value)
    }
    newline = "\r\n" if b"\r\n" in data else "\n"

    def column(line, offset):
        return len(data[starts[line - 1]:starts[line - 1] + offset].decode("utf-8")) + 1

    for name, function in functions(tree):
        if lines is not None and function.lineno not in lines:
            continue
        found = []
        seen = set()
        for statement in function.body:
            for node, kind, new in _walk(statement, docstrings):
                start = starts[node.lineno - 1] + node.col_offset
                end = starts[node.end_lineno - 1] + node.end_col_offset
                new_text = ast.unparse(ast.fix_missing_locations(new))
                if isinstance(node, ast.expr):
                    new_text = f"({new_text}{newline * (node.end_lineno - node.lineno)})"
                else:
                    new_text += newline * (node.end_lineno - node.lineno)
                if re.match(rb"\w", data[end:end + 1]) and new_text[-1].isalnum():
                    new_text += " "
                if start and re.match(rb"\w", data[start - 1:start]) and new_text[0].isalnum():
                    new_text = " " + new_text
                mutated = data[:start] + new_text.encode("utf-8") + data[end:]
                if mutated in seen:
                    continue
                seen.add(mutated)
                found.append((node, kind, mutated, data[start:end].decode("utf-8"), new_text.strip()))

        # Cap: take one of each kind in turn so no kind crowds out the others.
        by_kind = {}
        for item in found:
            by_kind.setdefault(item[1], []).append(item)
        chosen = []
        while len(chosen) < min(cap, len(found)):
            for items in by_kind.values():
                if items and len(chosen) < cap:
                    chosen.append(items.pop(0))

        for node, kind, mutated, before, after in chosen:
            source = mutated.decode("utf-8").encode(encoding)
            try:
                compile(source, "<planted>", "exec")
            except SyntaxError as error:
                # For example a removed assignment that a later `nonlocal` needs.
                if dropped is not None:
                    dropped.append(f"{name}:{node.lineno} {before!r}: {error.msg}")
                continue
            yield Bug(
                kind, name, node.lineno, node.end_lineno,
                column(node.lineno, node.col_offset), column(node.end_lineno, node.end_col_offset),
                before, after, source,
            )


def main(request_file):
    request = json.loads(Path(request_file).read_text(encoding="utf-8"))
    out = Path(request["out"])
    out.mkdir(parents=True, exist_ok=True)
    mutants, dropped = [], []
    for file, wanted in request["files"].items():
        lines = {item["startLine"] for item in wanted}
        for bug in plant(Path(file).read_bytes(), lines, request["limit"], dropped):
            name = f"{len(mutants) + 1}.mutant"
            (out / name).write_bytes(bug.source)
            mutants.append({
                "id": f"{file}:{bug.line}:{bug.column}:{bug.kind}:{len(mutants) + 1}",
                "file": file, "function": bug.function, "kind": bug.kind,
                "line": bug.line, "endLine": bug.end_line,
                "column": bug.column, "endColumn": bug.end_column,
                "before": bug.before, "after": bug.after, "mutant": name,
            })
    (out / "mutants.json").write_text(json.dumps({"mutants": mutants, "dropped": dropped}), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
