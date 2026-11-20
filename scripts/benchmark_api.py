"""Local route benchmark. No Bedrock/Athena calls, deployment or .env loading.

Example: LLM_PROVIDER=rule .venv/bin/python scripts/benchmark_api.py --output /tmp/after.json
Use --source-root /tmp/baseline --data-dir "$PWD/data" for a saved baseline source tree.
--engine static exercises packaged Parquet routing with QUERY_ENGINE=athena and blocks AWS.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
CASES = [
    ('meta', '/meta', {}),
    ('twin_cached', '/twin', {'start': '2026-08-24', 'days': '7'}),
    ('twin_new_week', '/twin', {'start': '2026-08-03', 'days': '7'}),
    ('room', '/twin/room', {'room_id': '310', 'date': '2026-08-24'}),
    ('anomalies', '/twin/anomalies', {}),
    ('briefing', '/briefing', {}),
    ('ask_room', '/ask', {'question': '310호 왜 그래?'}),
    ('ask_ranking', '/ask', {'question': '지난주 전기 사용량 Top 5 건물'}),
    ('ask_explain', '/ask', {'question': '제2공학관(재료관) 5월 왜 많이 썼어?'}),
]


def fingerprint(payload):
    """Ignore operational trace/pins and unordered campus-map rows; retain every numeric value."""
    payload = json.loads(json.dumps(payload, ensure_ascii=False, default=str))
    if isinstance(payload, dict):
        payload.pop('trace', None)
        payload.pop('pin_suggestion', None)
        for widget in payload.get('widgets', []):
            if widget['type'] == 'campus_map':
                widget['data'].sort(key=lambda row: row['building_code'])
    data = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()
    return hashlib.sha256(data).hexdigest()


def worker(args):
    sys.path.insert(0, str(args.source_root))
    start = time.perf_counter()
    from backend import handler
    import_ms = (time.perf_counter() - start) * 1000
    if args.engine == 'static':
        from backend import db
        def remote_forbidden():
            raise AssertionError('benchmark must not call AWS')
        db.AthenaEngine = remote_forbidden
    name, path, params = CASES[args.worker]
    params = dict(params)
    times, hashes = [], []
    for i in range(6):
        if name == 'twin_new_week':
            from datetime import date, timedelta
            params['start'] = str(date(2026, 8, 3) + timedelta(days=i * 7))
        start = time.perf_counter()
        status, payload = handler.route('POST' if path == '/ask' else 'GET', path,
                                       {} if path == '/ask' else params,
                                       params if path == '/ask' else None, {})
        times.append((time.perf_counter() - start) * 1000)
        assert status == 200
        hashes.append(fingerprint(payload))
    import resource
    print(json.dumps({'name': name, 'path': path, 'import_ms': import_ms, 'first_ms': times[0],
                      'warm_ms': statistics.median(times[1:]), 'fingerprints': hashes,
                      'max_rss_mib': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root', type=Path, default=ROOT)
    parser.add_argument('--data-dir', type=Path, default=ROOT / 'data')
    parser.add_argument('--output', type=Path, default=Path('/tmp/api-benchmark.json'))
    parser.add_argument('--engine', choices=['duckdb', 'static'], default='duckdb')
    parser.add_argument('--repeats', type=int, default=3)
    parser.add_argument('--worker', type=int)
    args = parser.parse_args()
    args.source_root, args.data_dir = args.source_root.resolve(), args.data_dir.resolve()
    if args.worker is not None:
        worker(args)
        return
    env = {**os.environ, 'PYTHONPATH': str(args.source_root), 'LLM_PROVIDER': 'rule',
           'QUERY_ENGINE': 'athena' if args.engine == 'static' else 'duckdb',
           'TEAM2_DATA_DIR': str(args.data_dir), 'TEAM2_STORE': 'file',
           'TEAM2_STORE_DIR': '/tmp/pnu-perf-benchmark-store', 'TEAM2_API_KEY': '',
           'LANGFUSE_PUBLIC_KEY': '', 'LANGFUSE_SECRET_KEY': ''}
    output = []
    for i, (name, path, _) in enumerate(CASES):
        runs = []
        for _ in range(args.repeats):
            command = [sys.executable, str(Path(__file__).resolve()), '--worker', str(i),
                       '--source-root', str(args.source_root), '--data-dir', str(args.data_dir),
                       '--engine', args.engine]
            result = subprocess.run(command, env=env, cwd=args.source_root,
                                    capture_output=True, text=True, check=True, timeout=120)
            runs.append(json.loads(result.stdout))
        row = {'name': name, 'path': path, 'runs': runs}
        for metric in ('import_ms', 'first_ms', 'warm_ms', 'max_rss_mib'):
            row[metric] = statistics.median(run[metric] for run in runs)
        output.append(row)
        print(name, {key: round(row[key], 3) for key in ('import_ms', 'first_ms', 'warm_ms', 'max_rss_mib')}, flush=True)
    args.output.write_text(json.dumps({'engine': args.engine, 'provider': 'rule', 'cases': output}, indent=2))


if __name__ == '__main__':
    main()
