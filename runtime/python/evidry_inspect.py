"""Reads Python source for Evidry: its functions, what it imports, and where tests go.

Run as:  python -I evidry_inspect.py <command> <project folder> <arguments>
  functions <file>...      the outermost functions and methods of each file, with their lines
  context <file>           the project files that file imports, and the test files that import it
  testfile <file>          where a new test file for that source file goes
Prints JSON. It only reads source; it never imports or runs the project's code.
"""

import ast
import json
import os
import sys
from pathlib import Path

SKIP = {"__pycache__", "node_modules", "build", "dist", "site-packages"}


def project_files(root):
    """Every .py file below the folder, as posix paths relative to it, in a stable order."""
    found = []
    for folder, names, files in os.walk(root):
        # Virtual environments and hidden folders are not part of the project.
        names[:] = sorted(
            n for n in names
            if n not in SKIP and not n.startswith(".") and not (Path(folder) / n / "pyvenv.cfg").exists()
        )
        for name in sorted(files):
            if name.endswith(".py"):
                found.append((Path(folder) / name).relative_to(root).as_posix())
    return found


def read_tree(root, file):
    return ast.parse((root / file).read_bytes(), filename=file)


def functions(root, files):
    def visit(node, prefix):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                yield prefix + child.name, child
            elif isinstance(child, ast.ClassDef):
                yield from visit(child, prefix + child.name + ".")
            else:
                yield from visit(child, prefix)

    found = []
    for file in files:
        seen = {}
        for name, node in visit(read_tree(root, file), ""):
            # `@overload` stubs and a property's setter share a name; numbered, as elsewhere.
            seen[name] = seen.get(name, 0) + 1
            found.append({
                "file": file,
                "name": name if seen[name] == 1 else f"{name}#{seen[name]}",
                "startLine": node.lineno,
                "endLine": node.end_lineno,
            })
    return found


def import_roots(root):
    return [root] + ([root / "src"] if (root / "src").is_dir() else [])


def module_files(roots, parts):
    """The files of a dotted module name: a module, or the __init__ of a package."""
    for base in roots:
        path = base.joinpath(*parts)
        if path.with_suffix(".py").is_file():
            yield path.with_suffix(".py")
        if (path / "__init__.py").is_file():
            yield path / "__init__.py"


def imports_of(root, file):
    """Project files that a file imports."""
    found = set()
    here = (root / file).parent
    for node in ast.walk(read_tree(root, file)):
        if isinstance(node, ast.Import):
            wanted = [(import_roots(root), alias.name.split(".")) for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            module = node.module.split(".") if node.module else []
            where = import_roots(root)
            if node.level:  # a relative import starts at this file's own folder
                base = here
                for _ in range(node.level - 1):
                    base = base.parent
                where = [base]
            wanted = [(where, module)] if module else []
            # "from package import module" imports the module when there is one.
            wanted += [(where, module + [alias.name]) for alias in node.names if alias.name != "*"]
        else:
            continue
        for where, parts in wanted:
            for path in module_files(where, parts):
                try:
                    found.add(path.resolve().relative_to(root.resolve()).as_posix())
                except ValueError:
                    pass  # outside the project
    found.discard(file)
    return found


def is_test(file):
    name = file.rsplit("/", 1)[-1]
    return name.startswith("test_") or name.endswith("_test.py")


def tests_using(root, file):
    users = []
    for candidate in project_files(root):
        if is_test(candidate) and file in imports_of(root, candidate):
            users.append(candidate)
    return users


def context(root, file):
    return sorted(imports_of(root, file) | set(tests_using(root, file)))


def testfile(root, file):
    existing = tests_using(root, file)
    tests = [f for f in project_files(root) if is_test(f)]
    if existing:
        folder = existing[0].rsplit("/", 1)[0] if "/" in existing[0] else ""
    elif tests:
        folder = tests[0].rsplit("/", 1)[0] if "/" in tests[0] else ""
    else:
        folder = "tests"
    stem = file.rsplit("/", 1)[-1][:-3]
    if stem == "__init__":
        stem = file.split("/")[-2] if "/" in file else "package"
    taken = set(project_files(root))
    n = 1
    while True:
        name = f"test_{stem}_evidry{'' if n == 1 else f'_{n}'}.py"
        path = f"{folder}/{name}" if folder else name
        if path not in taken and not (root / path).exists():
            return path
        n += 1


def main(argv):
    command, root = argv[0], Path(argv[1])
    if command == "functions":
        result = functions(root, argv[2:])
    elif command == "context":
        result = context(root, argv[2])
    elif command == "testfile":
        result = testfile(root, argv[2])
    else:
        raise SystemExit(f"unknown command: {command}")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(result))


if __name__ == "__main__":
    main(sys.argv[1:])
