"""Export a private read-only snapshot. Never serve this file as a web asset."""
import json
import os
from pathlib import Path
import sys
import tempfile
import time

from public_polls import _date, _summarize


def timestamp(value):
    seconds = _date(value) if isinstance(value, str) else None
    return int(seconds * 1000) if seconds is not None else None


def snapshot(root):
    announcements, source = root / 'announcements.json', root / 'feedback.jsonl'
    if announcements.stat().st_size > 512 * 1024 or source.stat().st_size > 32 * 1024 * 1024:
        raise ValueError('monitor source exceeds limit')
    data = json.loads(announcements.read_text(encoding='utf-8'))
    items = data if isinstance(data, list) else data['items']
    titles, comments, feedback = {}, {}, []
    for item in items:
        if isinstance(item, dict) and isinstance(item.get('poll'), dict):
            poll = item['poll']
            titles[item['id'], poll['id']] = {
                q['id']: q.get('question') or q['id'] for q in poll.get('questions', []) if q.get('type') == 'text'
            }

    def records():
        with source.open(encoding='utf-8') as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(row, dict):
                    continue
                kind, text = row.get('type'), row.get('message')
                if kind == 'poll':
                    yield line
                elif kind in ('bug', 'suggestion', 'other') and isinstance(text, str) and text.strip():
                    feedback.append({'at': timestamp(row.get('ts')), 'type': kind, 'text': text.strip()})

    def on_ballot(key, ts, texts):
        for qid, text in texts.items():
            comments.setdefault(key, []).append({'at': timestamp(ts), 'question': titles[key].get(qid, qid), 'text': text})

    now = time.time()
    polls = _summarize(data, records(), now, on_ballot=on_ballot)['polls']
    for poll in polls:
        rows = comments.get((poll['announcementId'], poll['pollId']), [])
        poll['comments'] = rows[::-1]
    return {'schema': 1, 'at': int(now * 1000), 'polls': polls, 'feedback': feedback[::-1]}


def export(root, target):
    encoded = json.dumps(snapshot(root), ensure_ascii=False, separators=(',', ':')).encode('utf-8', 'replace')
    if len(encoded) > 8 * 1024 * 1024:
        raise ValueError('monitor snapshot exceeds limit')
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        try:
            tmp.write(encoded)
            tmp.close()
            os.chmod(tmp.name, 0o640)
            os.replace(tmp.name, target)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


if __name__ == '__main__':
    export(Path(sys.argv[1]), Path(sys.argv[2]))
