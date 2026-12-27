"""Shared test paths. Only the test process imports the previous Python API."""
from pathlib import Path
import sys

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[1]
LEGACY = ROOT / 'legacy/python'
WEB = ROOT / 'src/main/resources/static'
TARGET = ROOT / 'target'
sys.path.insert(0, str(LEGACY))


def screenshot(name):
    folder = TARGET / 'screenshots'
    folder.mkdir(parents=True, exist_ok=True)
    return folder / name
