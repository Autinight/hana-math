"""Untimed work census for benchmark-dashboard-graph.mjs; same real frame entry."""
import cProfile
import hashlib
import json
from pathlib import Path
import pstats
import runpy
import sys

sys.argv.pop(0)
entry = Path(sys.argv[0])
sys.path.insert(0, str(entry.parents[1] / 'engine/src'))
from hana_math_engine import dashboard_factgraph as graph, research

counts = dict(reads=0, bytes=0, hashes=0, nodes=0, frontmatter=0, bodies=0, topology=0)
read_bytes, sha, parse, body, depths = (research.read_bytes, hashlib.sha256,
                                       research.parse_frontmatter, graph._parse_fact, graph._depths)


def read(path, **kwargs):
    data = read_bytes(path, **kwargs)
    if path.parent.name == 'facts':
        counts['reads'] += 1
        counts['bytes'] += len(data)
    return data


def digest(data=b'', **kwargs):
    if data.startswith(b'---\nfact_id: '):
        counts['hashes'] += 1
    return sha(data, **kwargs)


def count(key, func):
    def wrapper(arg):
        counts[key] += len(arg) if key == 'topology' else 1
        return func(arg)
    return wrapper


def version(project_id, hashes):
    counts['nodes'] += len(hashes)
    return as_of(project_id, hashes)


as_of = research.fact_index_as_of
research.read_bytes, hashlib.sha256, research.fact_index_as_of = read, digest, version
research.parse_frontmatter = count('frontmatter', parse)
graph._parse_fact = count('bodies', body)
graph._depths = count('topology', depths)
with cProfile.Profile() as profile:
    runpy.run_path(str(entry))['run'](sys.argv[1:])
# Cumulative times overlap. Only for locating cost, never in latency samples.
functions = {'inventory', '_dashboard_factgraph', 'fact', '_checked_fact', '_parse_fact',
             'parse_frontmatter', '_depths', 'read_bytes', 'dispatch'}
counts['profileMs'] = {name: round(row[3] * 1000, 2)
                       for (_, _, name), row in pstats.Stats(profile).stats.items() if name in functions}
print(json.dumps(counts))
