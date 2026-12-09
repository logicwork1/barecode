#!/usr/bin/env python3
"""Paired local coding pilot. Both harnesses must already be signed in to ChatGPT."""
import argparse
import json
import os
from pathlib import Path
import re
import signal
import shutil
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
APP = '/Applications/Barecode.app'
ENGINE_PROC = APP + '/Contents/MacOS/barecode-engine'
APP_PROC = APP + '/Contents/MacOS/Barecode'
ELECTRON = ROOT / 'desktop/node_modules/.bin/electron'
CASES = {
    'nearest_rank': {
        'file': 'percentile.js',
        'source': "exports.percentile = (values, p) => values.sort()[Math.floor(values.length * p / 100)];\n",
        'task': 'Fix percentile(values, p) in percentile.js. Use nearest rank: sort numerically, rank ceil(p * n / 100), and for p=0 return the minimum. Do not mutate the input. An empty array or a non-finite or out-of-range p must throw RangeError. Keep the CommonJS export. Modify the source file, then verify locally if useful.',
        'tests': """const assert = require('node:assert/strict'); const {percentile:p}=require('./percentile');
assert.equal(p([10,2,3],50),3); assert.equal(p([3,10,2],0),2); assert.equal(p([3,10,2],100),10);
assert.equal(p([-8,-9,0,4],25),-9); const a=[5,1,5,2];assert.equal(p(a,50),2);assert.deepEqual(a,[5,1,5,2]);
for(const x of [NaN, Infinity,-1,101]) assert.throws(()=>p([1],x),RangeError); assert.throws(()=>p([],50),RangeError);
""",
    },
    'compact_ranges': {
        'file': 'ranges.js',
        'source': "exports.compactRanges = values => values.sort().map(x => [x,x]);\n",
        'task': 'Fix compactRanges(values) in ranges.js. Given an array of integers, return sorted inclusive [start, end] pairs for runs of consecutive values. Ignore duplicates, handle negatives and empty arrays, and do not mutate the input. Keep the CommonJS export. Modify the source file, then verify locally if useful.',
        'tests': """const assert=require('node:assert/strict');const {compactRanges:r}=require('./ranges');
assert.deepEqual(r([]),[]);assert.deepEqual(r([10,2,1,2,11,4]),[[1,2],[4,4],[10,11]]);
assert.deepEqual(r([0,-2,1,-1,4,4]),[[-2,1],[4,4]]);assert.deepEqual(r([8]),[[8,8]]);
const a=[4,2,3];assert.deepEqual(r(a),[[2,4]]);assert.deepEqual(a,[4,2,3]);
""",
    },
}


def quiet(args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, **kwargs)


def processes():
    rows = subprocess.check_output(['/bin/ps', '-axo', 'pid=,command='], text=True).splitlines()
    return [(int(pid), argv) for row in rows if row.strip() for pid, argv in [row.strip().split(maxsplit=1)]]


def authority(kind):
    if kind != 'barecode':
        return False
    if any(argv.startswith(ENGINE_PROC + ' ') for _, argv in processes()):
        raise RuntimeError('Desktop has an active task; benchmark not started.')
    running = [pid for pid, argv in processes() if argv == APP_PROC]
    for pid in running:
        os.kill(pid, signal.SIGTERM)
    for _ in range(30):
        if not any(argv == APP_PROC for _, argv in processes()):
            return bool(running)
        time.sleep(.2)
    raise RuntimeError('Barecode must be closed while the benchmark uses its encrypted sign-in.')


def profile(root):
    home = str(Path.home().resolve())
    spec = root / 'tools.sb'
    spec.write_text(f'''(version 1)
(allow default)
(deny network*)
(deny file-read* (subpath {json.dumps(home)}))
(deny file-write* (require-all (vnode-type REGULAR-FILE) (require-not (subpath {json.dumps(str(root))}))))
(deny file-write* (subpath {json.dumps(home)}) (subpath "/Applications") (subpath "/Volumes") (subpath "/opt"))
''')
    return spec


def rows(stdout):
    for line in stdout.splitlines():
        if line.startswith('{'):
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                pass


def measured(kind, events):
    if kind == 'codex':
        usage = next((r.get('usage', {}) for r in reversed(events) if r.get('type') == 'turn.completed'), {})
        return {k: usage.get(k) for k in ('input_tokens', 'output_tokens', 'cached_input_tokens')}
    for r in reversed(events):
        if r.get('type') == 'meter':
            m = re.search(r'observed in/out/cached (\d+)/(\d+)/(\d+) tok', r['data'])
            if m:
                return dict(zip(('input_tokens', 'output_tokens', 'cached_input_tokens'), map(int, m.groups())))
    return {}


def run_cell(kind, name, case, options, parent, env):
    with tempfile.TemporaryDirectory(prefix=f'{name}-{kind}-', dir=parent) as td:
        root = Path(td).resolve()
        repo = root / 'workspace'; repo.mkdir()
        (repo / case['file']).write_text(case['source'])
        quiet(['git', 'init', '-q'], cwd=repo, check=True)
        cage = profile(root)
        if kind == 'barecode':
            config = root / 'run.json'
            config.write_text(json.dumps(dict(engine=str(options.engine.resolve()), profile=str(cage), cwd=str(repo),
                contextPath=str(root / 'memory/context.json'), task=case['task'], model=options.model, seconds=options.timeout)))
            cmd = [str(ELECTRON), str(ROOT / 'bench/barecode-bridge.cjs'), str(config)]
        else:
            cmd = ['codex', 'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--json', '--sandbox', 'workspace-write',
                   '-C', str(repo), '-m', options.model, '-c', 'model_reasoning_effort="medium"', case['task']]
        print(f'Running {name} / {kind}…', flush=True)
        start = time.monotonic()
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=root, env=env, start_new_session=True)
        timeout = False
        try:
            stdout, stderr = proc.communicate(timeout=options.timeout)
        except subprocess.TimeoutExpired:
            timeout = True
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                stdout, stderr = proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                stdout, stderr = proc.communicate()
        seconds = round(time.monotonic() - start, 2)
        results = list(rows(stdout))
        result = dict(task=name, harness=kind, seconds=seconds, status='timeout' if timeout or proc.returncode == 124 else
                      'completed' if proc.returncode == 0 else 'error', exit_code=proc.returncode, **measured(kind, results))
        if proc.returncode != 0:
            error = next((r.get('data') for r in reversed(results) if r.get('type') == 'error'), None)
            last = [line for line in stderr.splitlines() if not line.startswith('[')]
            result['error'] = str(error or (last[-1] if last else 'Runner did not complete'))[:350]
        # The model has exited before we write the hidden grader into the test workspace.
        result['passed'] = False
        if repo.is_dir() and repo.resolve() == repo and proc.returncode == 0:
            with tempfile.TemporaryDirectory(prefix='grader-', dir=root) as gd:
                test_file = Path(gd) / 'grade.cjs'
                source = case['tests'].replace("'./" + Path(case['file']).stem + "'", json.dumps(str(repo / case['file'])))
                test_file.write_text(source)
                score = quiet(['/usr/bin/sandbox-exec', '-f', str(cage), shutil.which('node'), str(test_file)],
                              cwd=repo, env={'PATH': os.environ['PATH']}, timeout=10)
                result['passed'] = score.returncode == 0
        return result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--engine', type=Path, required=True, help='Rust binary built with --features bench-sandbox')
    ap.add_argument('--model', default='gpt-6.2-sol')
    ap.add_argument('--timeout', default=120, type=int)
    ap.add_argument('--out', type=Path, required=True)
    o = ap.parse_args()
    support = quiet([str(o.engine.resolve()), '--bench-sandbox-supported'], timeout=5)
    if support.returncode != 0 or support.stdout.strip() != 'bench-sandbox':
        ap.error('Use a macOS engine built with --features bench-sandbox.')
    env = os.environ.copy()
    for proto, proxy in urllib.request.getproxies().items():
        if proto in ('http', 'https'):
            env.setdefault(proto.upper() + '_PROXY', proxy)
    state = {'suite': 'barecode-local-pilot-v1', 'model': o.model, 'effort': 'medium', 'engine': quiet([str(o.engine.resolve()), '--version']).stdout.strip(),
             'codex': quiet(['codex', '--version']).stdout.strip(), 'timeout_seconds': o.timeout, 'results': []}
    o.out = o.out.resolve()
    def publish():
        o.out.write_text(json.dumps(state, indent=2, ensure_ascii=False) + '\n')
    publish()
    with tempfile.TemporaryDirectory(prefix='barecode-pilot-') as d:
        try:
            was_open = authority('barecode')
            for i, (name, case) in enumerate(CASES.items()):
                for kind in (('barecode', 'codex') if i == 0 else ('codex', 'barecode')):
                    r = run_cell(kind, name, case, o, Path(d), env)
                    state['results'].append(r); publish(); print(json.dumps(r), flush=True)
        finally:
            if locals().get('was_open'):
                subprocess.run(['/usr/bin/open', APP], check=False)


if __name__ == '__main__':
    main()
