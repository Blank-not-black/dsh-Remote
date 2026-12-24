import json
import tempfile
import unittest
from pathlib import Path

from pull import LIMIT, store


def sample(at):
    return json.dumps({
        "schema": 1, "at": at, "polls": [],
        "feedback": [{"at": at, "type": "other", "text": "synthetic-feedback-v1"}]
    }).encode()


class Receive(unittest.TestCase):
    def test_replace_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            target = folder / "snapshot.json"
            store(sample(1000000), folder, 1000000)
            store(sample(1000000), folder, 1000001)
            store(sample(1030000), folder, 1030001)
            self.assertEqual(json.loads(target.read_bytes())["at"], 1030000)
            self.assertEqual(list(folder.iterdir()), [target])

    def test_bad_input_preserves_last_good(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            store(sample(1000000), folder, 1000000)
            target = folder / "snapshot.json"
            previous = target.read_bytes()
            for bad in (b"", b"{", b"X" * (LIMIT + 1), sample(999999),
                        sample(1006000), sample(1000001).replace(b"synthetic", b"other")):
                with self.assertRaises(ValueError):
                    store(bad, folder, 1000000)
                self.assertEqual(target.read_bytes(), previous)
            with self.assertRaises(ValueError):
                store(sample(1000000), folder, 1120000)
            self.assertEqual(target.read_bytes(), previous)


if __name__ == "__main__":
    unittest.main()
