"""Emit a synthetic snapshot only. This account never reads the live snapshot."""
import json
import os
import sys
import time

if os.environ.get("SSH_ORIGINAL_COMMAND") != "fixture-v1":
    sys.exit(64)
now = int(time.time() * 1000)
print(json.dumps({
    "schema": 1, "at": now, "polls": [],
    "feedback": [{"at": now, "type": "other", "text": "synthetic-feedback-v1"}],
}))
