"""Poll fixed test predicates without Playwright's in-page eval under strict CSP."""
from time import monotonic


def wait_until(page, predicate, timeout=30):
    deadline = monotonic() + timeout
    while not page.evaluate(predicate):
        if monotonic() >= deadline:
            raise AssertionError(f'Browser condition timed out: {predicate}')
        page.wait_for_timeout(50)
