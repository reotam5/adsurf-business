"""Release sequencing over concrete generation/legacy protocols.
The application recovery runner and schema installer are fixed modules supplied
by the same immutable API image; no uploaded shell or caller script executes.
"""

import json, pathlib, time
from generation_shutdown import drain_group, ready_group, configure_roles, persist
from legacy_transition import terminate_known_legacy


def prepare(call, directory, legacy=False):
    directory = pathlib.Path(directory)
    if legacy:
        return terminate_known_legacy(call, directory / 'old')
    return drain_group(call, directory / 'old')


def accept_recovery(raw, release, allow_pending=False):
    rows = []
    for line in raw.splitlines():
        try:
            x = json.loads(line)
        except ValueError:
            continue
        if isinstance(x, dict) and x.get('type') == 'adsurf_recovery_v1':
            rows.append(x)
    if len(rows) != 1:
        raise ValueError('Missing or ambiguous recovery summary')
    r = rows[0]
    if type(r.get('cap')) is not int or not 1 <= r['cap'] <= 10 or type(r.get('blocked')) is not bool:
        raise ValueError('Recovery pass invalid cap or blocked flag')
    if r.get('release') != release:
        raise ValueError('Wrong recovery release')
    lanes = r.get('lanes')
    if not isinstance(lanes, dict) or set(lanes) != {'llm', 'uncertain', 'invoice'}:
        raise ValueError('Wrong recovery lanes')
    for result in lanes.values():
        keys = ['attempted', 'completed', 'failed', 'integrityConflicts', 'remainingEligible', 'unknownRetained']
        if not isinstance(result, dict) or set(result) != set(keys) or any(type(result.get(k)) is not int or result[k] < 0 for k in keys):
            raise ValueError('Invalid recovery counters')
        if result['attempted'] > r['cap'] or result['completed'] > result['attempted']:
            raise ValueError('Inconsistent recovery counts')
        if result['failed'] or result['integrityConflicts']:
            raise ValueError('Recovery failure or integrity conflict')
    pending = any(result['remainingEligible'] for result in lanes.values())
    if r['blocked'] != pending:
        raise ValueError('Inconsistent recovery blocked flag')
    if pending and not allow_pending:
        raise ValueError('Recovery unresolved')
    # unknownRetained is safely quarantined, never permission to resend and never
    # a permanent refusal solely because a known unknown remains on record.
    return r


def rollback_new(call, directory, new_images, restore):
    # No restore callback runs until BOTH exact new generations are proven drained.
    # restore is an internal receiver closure over its saved immutable compose,
    # never uploaded content or proof supplied by the caller.
    proof = drain_group(call, pathlib.Path(directory) / 'rollback-new', new_images)
    restore()
    return proof


def recover_until_ready(call, config, directory, release, image, project_directory):
    from owned_release_job import execute

    deadline = time.monotonic() + 660
    for attempt in range(64):
        if time.monotonic() >= deadline:
            raise ValueError('Recovery lease wait deadline; no activation')
        raw, owned = execute(call, config, pathlib.Path(directory) / str(attempt), 'recovery', release, image, project_directory)
        result = accept_recovery(raw, release, allow_pending=True)
        if owned.get('state', {}).get('ExitCode') != (1 if result['blocked'] else 0):
            raise ValueError('Recovery exit disagrees with summary')
        persist(pathlib.Path(directory) / ('pass-' + str(attempt) + '.json'), result)
        if not result['blocked']:
            return result
        # A full capped batch can make progress immediately. An unexpired claim
        # requires a quiet bounded wait, never stealing or force-expiring it.
        if not any(x['attempted'] >= 10 for x in result['lanes'].values()):
            time.sleep(min(30, max(0, deadline - time.monotonic())))
    raise ValueError('Recovery bounded pass cap; no activation')
