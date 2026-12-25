"""PulseCart lightweight background worker for multi-container OpsPilot testing."""
import json
import os
import signal
import sys
import time
from datetime import datetime, timezone

APP_VERSION = os.getenv("APP_VERSION", "1.0.0")
WORKER_MODE = os.getenv("WORKER_MODE", "normal")
HEARTBEAT_SECONDS = max(1, int(os.getenv("HEARTBEAT_SECONDS", "5")))

running = True


def _handle_signal(signum, _frame):
    global running
    running = False
    print(
        json.dumps(
            {
                "component": "pulsecart-worker",
                "event": "signal_received",
                "signal": signum,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        ),
        flush=True,
    )


def main():
    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    jobs_processed = 0
    print(
        json.dumps(
            {
                "component": "pulsecart-worker",
                "event": "started",
                "version": APP_VERSION,
                "mode": WORKER_MODE,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        ),
        flush=True,
    )

    while running:
        jobs_processed += 1
        print(
            json.dumps(
                {
                    "component": "pulsecart-worker",
                    "event": "heartbeat",
                    "version": APP_VERSION,
                    "mode": WORKER_MODE,
                    "jobs_processed": jobs_processed,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
            ),
            flush=True,
        )
        for _ in range(HEARTBEAT_SECONDS * 10):
            if not running:
                break
            time.sleep(0.1)

    print(
        json.dumps(
            {
                "component": "pulsecart-worker",
                "event": "stopped",
                "jobs_processed": jobs_processed,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        ),
        flush=True,
    )
    sys.exit(0)


if __name__ == "__main__":
    main()
