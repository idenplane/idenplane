"""Every third-party module the package imports is a declared dependency.

A module imported at the top level of the package must be installed on every
supported Python, so its distribution must be in ``[project] dependencies``
without an environment marker. ``typing_extensions`` was once declared only
for Python < 3.11 while every module imported it, and a plain
``pip install idenplane`` on 3.11+ failed with ModuleNotFoundError.
"""

from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[1] / "idenplane"
PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"

# Import name -> distribution that provides it.
DISTRIBUTIONS = {
    "requests": "requests",
    "jwt": "pyjwt",
    "cryptography": "pyjwt",  # PyJWT[crypto]
    "typing_extensions": "typing-extensions",
}
# Integrations import their framework only when used, through an extra.
OPTIONAL = {"fastapi", "starlette", "flask", "werkzeug", "django", "asgiref"}


def _declared() -> dict[str, str]:
    """Distribution name -> its environment marker ('' when none)."""
    text = PYPROJECT.read_text(encoding="utf-8")
    block = re.search(r"^dependencies\s*=\s*\[(.*?)^\]", text, re.S | re.M)
    assert block, "pyproject.toml has no [project] dependencies"
    declared: dict[str, str] = {}
    for spec in re.findall(r'"([^"]+)"', block.group(1)):
        requirement, _, marker = spec.partition(";")
        name = re.match(r"[A-Za-z0-9_.-]+", requirement.strip())
        assert name, spec
        declared[name.group(0).lower().replace("_", "-")] = marker.strip()
    return declared


def _top_level_imports(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names: set[str] = set()
    for node in tree.body:
        if isinstance(node, ast.Import):
            names.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            names.add(node.module.split(".")[0])
    return names


def test_top_level_imports_are_unconditional_dependencies() -> None:
    declared = _declared()
    problems = []
    for path in sorted(PACKAGE.rglob("*.py")):
        integration = "integrations" in path.parts
        for name in sorted(_top_level_imports(path)):
            if name in sys.stdlib_module_names or name in {"idenplane", "__future__"}:
                continue
            if integration and name in OPTIONAL:
                continue
            dist = DISTRIBUTIONS.get(name)
            where = path.relative_to(PACKAGE.parent)
            if dist is None:
                problems.append(f"{where}: map the import {name!r} to its distribution in this test")
            elif dist not in declared:
                problems.append(f"{where}: imports {name!r}, but {dist} is not a dependency")
            elif declared[dist]:
                problems.append(
                    f"{where}: imports {name!r} on every Python, but {dist} "
                    f"is declared only for {declared[dist]!r}"
                )
    assert problems == []
