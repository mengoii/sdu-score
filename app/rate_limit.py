"""A small in-memory rate limiter for the AI assistant (every question can cost paid Gemini calls).

Two kinds of limits, numbers from settings:
- per visitor IP: ASSISTANT_PER_MINUTE and ASSISTANT_PER_DAY questions;
- for the whole site: ASSISTANT_SITE_PER_DAY questions, whatever the IP. A visitor can fake the
  X-Forwarded-For header and look like a new IP, so this site-wide cap is what really protects the quota.

The counters live in this server process: they reset on restart and are not shared between several
processes. That is enough for the single instance on Render.
"""

import math
import time
from collections import defaultdict, deque
from threading import Lock

from fastapi import Request

from app.config import settings
from app.errors import TooManyRequestsError

clock = time.monotonic  # replaced in tests to move time forward


class SlidingWindow:
    """Remembers request times per key and tells whether one more request fits in the last `seconds`."""

    def __init__(self, seconds: int):
        self.seconds = seconds
        self.hits: dict[str, deque[float]] = defaultdict(deque)

    def wait_time(self, key: str, limit: int, now: float) -> float:
        """0 if one more request is allowed, otherwise the seconds until the oldest one expires."""
        hits = self.hits[key]
        while hits and hits[0] <= now - self.seconds:
            hits.popleft()
        if not hits:
            del self.hits[key]  # forget visitors who stopped asking
            return 0
        return hits[0] + self.seconds - now if len(hits) >= limit else 0

    def add(self, key: str, now: float) -> None:
        self.hits[key].append(now)


_minute, _day = SlidingWindow(60), SlidingWindow(24 * 3600)
_lock = Lock()
SITE = "*"  # the key for the site-wide counter (never a real IP)


def _human(seconds: float) -> str:
    seconds = math.ceil(seconds)
    if seconds < 60:
        return f"{seconds} сек."
    if seconds < 3600:
        return f"{math.ceil(seconds / 60)} мин."
    return f"{math.ceil(seconds / 3600)} ч."


def assistant_rate_limit(request: Request) -> None:
    """FastAPI dependency: count one assistant question or answer 429 Too Many Requests."""
    ip = request.client.host if request.client else "unknown"
    now = clock()
    with _lock:
        wait = _day.wait_time(SITE, settings.assistant_site_per_day, now)
        if wait:
            raise TooManyRequestsError(
                f"Дневной лимит ИИ-помощника для сайта исчерпан. Попробуйте через {_human(wait)}",
                math.ceil(wait))
        wait = max(_minute.wait_time(ip, settings.assistant_per_minute, now),
                   _day.wait_time(ip, settings.assistant_per_day, now))
        if wait:
            raise TooManyRequestsError(f"Слишком много вопросов. Попробуйте через {_human(wait)}", math.ceil(wait))
        _minute.add(ip, now)
        _day.add(ip, now)
        _day.add(SITE, now)


def reset() -> None:
    """Forget all counters (used by the tests)."""
    with _lock:
        _minute.hits.clear()
        _day.hits.clear()
