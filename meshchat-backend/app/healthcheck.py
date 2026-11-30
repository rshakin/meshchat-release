"""Container health check: ``python -m app.healthcheck`` exits 0 when the back end answers."""

import sys
import urllib.error
import urllib.request

URL = "http://127.0.0.1:8000/api/health"


def check(url: str = URL) -> int:
    try:
        with urllib.request.urlopen(url, timeout=4):
            return 0
    except urllib.error.HTTPError as error:
        return 0 if error.code == 401 else 1  # 401: up, and asking for a sign-in
    except OSError:
        return 1


if __name__ == "__main__":
    sys.exit(check())
