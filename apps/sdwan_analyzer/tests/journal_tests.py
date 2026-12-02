"""Recent Changes journal: synthetic evidence, no NCOS or HTTP I/O."""
from analyzer import journal
from analyzer import service
from analyzer import foundation
from analyzer import query

check = None


def bind(callback):
    global check
    check = callback


def _obs(ts, wan=None, bond=None, events=None):
    result = {'collected_ts': ts}
    if wan is not None:
        result['wan'] = {'paths': [
            {'uid': uid, 'object_class': 'physical',
             'connection_state': state} for uid, state in wan]}
    if bond is not None:
        result['wbond'] = [bond]
    if events is not None:
        result['steering_events'] = events
    return result


def _bond(link='up', attach='attached'):
    return {'iface': 'gres-hub0', 'link_state': link, 'members': [
        {'member_uid': 'mdm-1', 'attach_state': attach}]}


def test_journal_history_and_dedupe():
    print('test_journal_history_and_dedupe')
    t = 1796140000
    sink = journal.Journal(t-3600, t+3600)
    event = {'steering_rule': 'Office 365', 'metric_ts': t+15,
             'reason': 'path change', 'wan_from': 'Ethernet',
             'wan_to': 'T-Mobile', 'total_flows_moved': 4,
             'wan_from_uid': 'ethernet-wan', 'wan_to_uid': 'mdm-1'}
    sink.add(_obs(t, [('mdm-1', 'connected')], _bond(), [event]))
    sink.add(_obs(t+60, [('mdm-1', 'disconnected')],
                  _bond('down', 'detached'), [event]))
    sink.add(_obs(t+120, [('mdm-1', 'disconnected')],
                  _bond('down', 'detached'), [event]))
    out = sink.result({'truncated': False, 'skipped_lines': 0})
    kinds = [e['kind'] for e in out['entries']]
    check(kinds.count('steering_event') == 1,
          'repeated cached NCOS event stored once in journal')
    check(kinds.count('wan_state') == 1,
          'connected to disconnected emits one observed WAN transition')
    check(kinds.count('bond_state') == 1 and kinds.count('bond_member') == 1,
          'bond link and attachment changes are separately evidenced')
    observed = [e for e in out['entries'] if e['kind'] == 'wan_state'][0]
    check(observed['time_semantics'] == 'between_observations' and
          observed['details']['previous_observed_ts'] == t,
          'WAN change retains previous measurement timestamp')
    check(out['entries'][0]['timestamp'] == t+60,
          'journal entries are returned newest first')
    check(not out['coverage_partial'], 'complete scan does not report partial coverage')


def test_journal_partial_and_unknown():
    print('test_journal_partial_and_unknown')
    t = 1796140000
    sink = journal.Journal(t-3600, t+3600)
    sink.add(_obs(t, [('mdm-1', 'unknown')]))
    sink.add(_obs(t+60, [('mdm-1', 'connected')]))
    sink.add({'collected_ts': t+100})       # unrelated successful collector
    sink.add(_obs(t+120, [('mdm-1', 'disconnected')]))
    result = sink.result({'truncated': True, 'skipped_lines': 3})
    check(len(result['entries']) == 1 and
          result['entries'][0]['timestamp'] == t+120,
          'no invented transition from missing or unknown baselines')
    check(result['coverage_partial'], 'truncated scan is marked partial')
    sink.add(_obs(t+130, events=[
        {'metric_ts': t-99999, 'steering_rule': 'Old event'}]))
    check(len(sink.result({'truncated': False})['entries']) == 1,
          'stale NCOS event outside journal window is not presented as recent')


def test_journal_definition_changes():
    print('test_journal_definition_changes')
    t = 1796140000
    sink = journal.Journal(t-3600, t+3600)
    transition = {'detected_ts': t+10,
                  'events': [{'rule_name': 'Best Effort',
                              'rule_key': 'best effort',
                              'change_type': 'rule_priority_changed',
                              'field': 'trigger_priority',
                              'previous': [20], 'current': [10],
                              'from_version': 2, 'to_version': 3,
                              'previous_observed_ts': t,
                              'derived_from': 'live_observation'}]}
    sink.merge_definition_changes({'transitions': [transition]})
    sink.merge_definition_changes({'transitions': [transition]})
    entry = sink.result({'truncated': False})['entries']
    check(len(entry) == 1 and entry[0]['kind'] == 'definition_change',
          'definition version change deduplicates by version and rule')
    check(entry[0]['summary'] == 'Rule priority changed' and
          entry[0]['details']['previous'] == [20],
          'definition journal retains values without claiming a user edit')


def test_journal_keeps_latest_across_sources():
    print('test_journal_keeps_latest_across_sources')
    t = 1796140000
    sink = journal.Journal(t-3600, t+3600)
    # Configuration transitions are returned newest-first; older details
    # added afterward must not evict a more recent NCOS event.
    sink.add(_obs(t+350, events=[
        {'metric_ts': t+300, 'steering_rule': 'Latest event',
         'reason': 'path change'}]))
    transitions = []
    for i in range(journal.MAX_JOURNAL_EVENTS + 15):
        transitions.append({
            'detected_ts': t+200-i,
            'events': [{'rule_name': 'Rule {}'.format(i),
                        'rule_key': 'rule-{}'.format(i),
                        'change_type': 'rule_priority_changed',
                        'from_version': i+1, 'to_version': i+2}]})
    sink.merge_definition_changes({'transitions': transitions})
    result = sink.result({'truncated': False})
    check(result['entries'][0]['timestamp'] == t+300,
          'latest event survives larger older configuration history')
    check(result['events_truncated'],
          'bounded journal reports retained-entry truncation')


def test_latest_ncos_cache_merging():
    print('test_latest_ncos_cache_merging')
    t = 1796140000
    sink = journal.Journal(t-3600, t)
    stored = {'steering_rule': 'Webmail', 'metric_ts': t-60,
              'reason': 'path changed', 'wan_from_uid': 'ethernet-wan',
              'wan_to_uid': 'mdm-1', 'wan_from': 'Ethernet',
              'wan_to': 'T-Mobile'}
    cached = dict(stored)
    cached.pop('metric_ts')
    cached['epoch'] = t-60
    sink.add(_obs(t-55, events=[stored]))
    sink.add_current_events([cached], t)
    out = sink.result({'truncated': False})
    check(len(out['entries']) == 1 and out['last_ncos_event'] is None,
          'cached and persisted same native NCOS event are merged once')

    older = dict(cached)
    older['epoch'] = t-90000
    older['steering_rule'] = 'Older policy'
    old_sink = journal.Journal(t-3600, t)
    old_sink.add_current_events([older], t)
    out = old_sink.result({'truncated': False})
    check(not out['entries'] and
          out['last_ncos_event']['timestamp'] == t-90000,
          'out-of-window event is explicitly preserved only as older context')
    check(out['last_ncos_event']['time_semantics'] == 'ncos_event_time',
          'out-of-window event keeps native event epoch')

def test_material_wbond_weight_adjustments():
    print('test_material_wbond_weight_adjustments')
    t = 1796140000
    sink = journal.Journal(t-3600, t+10800)
    def sample(ts, dl, ul=33):
        b = _bond()
        b['members'][0]['current_download_weight'] = dl
        b['members'][0]['current_upload_weight'] = ul
        return _obs(ts, bond=b)
    sink.add(sample(t, 33))
    sink.add(sample(t+60, 38))
    check(not sink.result({'truncated': False})['entries'],
          'small WBOND weight fluctuations do not flood events')
    sink.add(sample(t+120, 57))
    rows = sink.result({'truncated': False})['entries']
    check(len(rows) == 1 and rows[0]['kind'] == 'bond_weight_adjustment',
          'material dynamic WBOND weight change creates one observed entry')
    check(rows[0]['summary'] == 'WBOND download weights changed (1 member)',
          'journal heading identifies direction and affected member count');
    check(rows[0]['source'] == 'Observed' and
          rows[0]['time_semantics'] == 'between_observations',
          'weight adjustment is labelled an observation, not an NCOS event')
    details = rows[0]['details']
    check(details['changed_members'][0]['previous'] == 38 and
          details['changed_members'][0]['current'] == 57,
          'weight journal preserves actual measured before/after values')
    sink.add(sample(t+9000, 10))
    check(len(sink.result({'truncated': False})['entries']) == 1,
          'long measurement gaps do not assert uninterrupted weight shifts')


def test_journal_service_contract():
    print('test_journal_service_contract')
    t = 1796140000
    svc = object.__new__(service.AnalyzerService)
    svc._clock = lambda: t
    seen = []
    def scan(start, end, sinks):
        seen.append((start, end))
        sinks[0].add(_obs(t-90, [('mdm-1', 'connected')]))
        sinks[0].add(_obs(t-30, [('mdm-1', 'disconnected')]))
        return {'requested_start': start, 'requested_end': end,
                'observations_scanned': 2, 'truncated': False,
                'skipped_lines': 0}
    svc._scan_history = scan
    svc._view_inputs = lambda: ({'timestamp': t,
        'traffic_steering': {'events': [
            {'epoch': t-120, 'steering_rule': 'Webmail', 'reason': 'selection'}]}}, {}, {})
    original = foundation.steering_changes_view
    foundation.steering_changes_view = lambda *args: {'transitions': []}
    try:
        svc._config_store = None
        svc._defs_tracker = None
        out = svc.query_journal('hours=6&limit=2')
        check(seen == [(t-6*3600, t)] and out['window']['hours'] == 6,
              'journal service uses configured bounded history window')
        check(len(out['entries']) == 2 and
              set(e['kind'] for e in out['entries']) ==
              {'wan_state', 'steering_event'},
              'service combines stored transitions with the cached NCOS event')
        try:
            svc.query_journal('hours=48')
            check(False, 'invalid journal period rejected')
        except query.QueryError as err:
            check(err.status == 400, 'unsupported journal window returns HTTP 400')
    finally:
        foundation.steering_changes_view = original


TESTS = [test_journal_history_and_dedupe, test_journal_partial_and_unknown,
         test_material_wbond_weight_adjustments,
         test_latest_ncos_cache_merging,
         test_journal_keeps_latest_across_sources,
         test_journal_definition_changes, test_journal_service_contract]
