"""Historical data for public reads, pruning and revocation. No retired dispatch calls."""
import json


def goal(id_, title, **fields):
    return {
        'subgoalId': id_, 'title': title, 'description': '', 'status': 'active',
        'dependsOnFactIds': [], 'dependsOnSubgoalIds': [], 'solvedFactIds': [],
        'abandonedReason': None, 'delegatedProjectId': None, 'reopenHistory': [],
        'createdBy': 'main', 'createdAt': '2026-12-01T00:00:00Z', 'updatedAt': '2026-12-01T00:00:00Z',
        **fields,
    }


def write_subgoals(shared, *records):
    store = {'version': 1, 'nextSeq': len(records) + 1, 'subgoals': records}
    (shared / 'subgoals.json').write_text(json.dumps(store, ensure_ascii=False), encoding='utf-8')
