"""Receive one synthetic snapshot over SSH. No production mode in this drill."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

LIMIT = 8 * 1024 * 1024
DIRECTORY = Path("/run/dsh-feedback-drill")


def store(raw, directory, now):
    if not raw or len(raw) > LIMIT:
        raise ValueError("invalid length")
    obj = json.loads(raw)
    at = obj["at"]
    if type(at) is not int or not now - 120000 < at <= now + 5000:
        raise ValueError("invalid time")
    if type(obj["schema"]) is not int or obj != {"schema": 1, "at": at, "polls": [],
               "feedback": [{"at": at, "type": "other", "text": "synthetic-feedback-v1"}]}:
        raise ValueError("fixture expected")
    dest = directory / "snapshot.json"
    if dest.exists():
        previous = json.loads(dest.read_bytes())["at"]
        if at < previous:
            raise ValueError("older snapshot")
        if at == previous:
            return
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
        try:
            tmp.write(json.dumps(obj, separators=(",", ":")).encode())
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            os.replace(tmp.name, dest)
        finally:
            tmp.close()
            Path(tmp.name).unlink(missing_ok=True)


def pull():
    with subprocess.Popen(["/usr/bin/ssh", "-F", "/opt/dsh-feedback-drill/ssh_config",
                           "-T", "source", "fixture-v1"], stdout=subprocess.PIPE,
                          stdin=subprocess.DEVNULL) as proc:
        raw = proc.stdout.read(LIMIT + 1)
        if len(raw) > LIMIT:
            proc.kill()
        if proc.wait() or len(raw) > LIMIT:
            raise RuntimeError("transport failed")
    store(raw, DIRECTORY, int(time.time() * 1000))


if __name__ == "__main__":
    try:
        pull()
        print("synthetic snapshot verified")
    except Exception as exc:
        print("synthetic pull failed", type(exc).__name__, file=sys.stderr)
        sys.exit(1)
