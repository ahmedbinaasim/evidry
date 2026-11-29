"""T04 throwaway: plant the six kinds of Python bug (spec section 7).

Each bug rewrites only the bytes of one syntax node and keeps the line count, so
comments, formatting and line numbers stay put.
"""

import ast
import io
import re
import tokenize
from dataclasses import dataclass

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
    before: str
    after: str
    source: bytes  # the whole mutated file, in its original encoding
    change: tuple  # (parsed tree, node, replacement), to check the splice against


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
                if type(child).__name__ != "TemplateStr":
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


def _functions(tree):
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


def plant(raw: bytes, cap: int = 20, dropped: list | None = None):
    """Yields every bug for the file, at most `cap` per function, spread across kinds."""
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

    for name, function in _functions(tree):
        original = ast.dump(function)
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
                found.append((node, kind, new, mutated, data[start:end].decode("utf-8"), new_text.strip()))
        assert ast.dump(function) == original

        # Cap: take one of each kind in turn so no kind crowds out the others.
        by_kind = {}
        for item in found:
            by_kind.setdefault(item[1], []).append(item)
        chosen = []
        while len(chosen) < min(cap, len(found)):
            for items in by_kind.values():
                if items and len(chosen) < cap:
                    chosen.append(items.pop(0))

        for node, kind, new, mutated, before, after in chosen:
            source = mutated.decode("utf-8").encode(encoding)
            try:
                compile(source, "<planted>", "exec")
            except SyntaxError as error:
                if dropped is not None:
                    dropped.append(f"{name}:{node.lineno} {before!r}: {error.msg}")
                continue
            yield Bug(
                kind, name, node.lineno, node.end_lineno, before, after,
                source,
                (tree, node, new),
            )


def _expected_tree(tree, target, new):
    """ast.dump of the file with `target` replaced by `new`, made without touching text."""
    for parent in ast.walk(tree):
        for field, value in ast.iter_fields(parent):
            if value is target:
                setattr(parent, field, new)
                try:
                    return _dump(tree)
                finally:
                    setattr(parent, field, target)
            if isinstance(value, list):
                for i, item in enumerate(value):
                    if item is target:
                        value[i] = new
                        try:
                            return _dump(tree)
                        finally:
                            value[i] = target
    raise LookupError("node not found")


def _dump(tree):
    # Reparse so that equivalent shapes (e.g. a negative constant) compare equal.
    return ast.dump(ast.parse(ast.unparse(tree)))


def spliced_as_intended(bug: Bug) -> bool:
    return _dump(ast.parse(bug.source)) == _expected_tree(*bug.change)
