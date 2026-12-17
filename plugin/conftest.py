"""Loads Saleor's own test setup (database, fixtures) for the plugin's tests, which run inside the Saleor container."""

import importlib.util
import os
import sys

SALEOR_ROOT = os.environ.get("SALEOR_ROOT", "/app")
sys.path.insert(0, SALEOR_ROOT)
_spec = importlib.util.spec_from_file_location("saleor_root_conftest", os.path.join(SALEOR_ROOT, "conftest.py"))
_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_module)
globals().update({name: value for name, value in vars(_module).items() if not name.startswith("__")})
