"""Project paths for Java package verification."""
from pathlib import Path

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[1]
TARGET = ROOT / "target"


def screenshot(name):
    folder = TARGET / 'screenshots'
    folder.mkdir(parents=True, exist_ok=True)
    return folder / name
