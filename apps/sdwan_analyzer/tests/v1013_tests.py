"""v1.0.13 bond policy and membership transitions; synthetic, no router I/O."""
from analyzer import bond_config
from analyzer import journal

check = None


def bind(callback):
    global check
    check = callback


def _wan(kind, rule, carrier=None, service=None, connected='connected'):
    info = {'type': kind, 'config_id': rule}
    if service:
        info['service_type'] = service
    return {'info': info, 'status': {'connection_state': connected},
            'diagnostics': {'CARRID': carrier} if carrier else {}}


def test_configuration_membership_independent_of_runtime():
    print('test_configuration_membership_independent_of_runtime')
    raw = [{'_id_': 'bond-1', 'name': 'Business Bond',
            'dynamic_weight': True,
            'members': [{'_id_': 'c1', 'trigger_string': 'type|is|ethernet',
                         'weight': 50},
                        {'_id_': 'c2',
                         'trigger_string': 'type|is|none%config_name|is|Backup LTE',
                         'weight': 70}]}]
    state, bonds = bond_config.normalize_config(raw)
    rules = [{'_id_': 'wan-eth', 'trigger_name': 'Ethernet',
              'trigger_string': 'type|is|ethernet'},
             {'_id_': 'wan-lte', 'trigger_name': 'Backup LTE',
              'trigger_string': 'type|is|mdm'}]
    devices = {'ethernet-wan': _wan('ethernet', 'wan-eth', connected='disconnected'),
               'mdm-2': _wan('mdm', 'wan-lte', 'Verizon', 'LTE')}
    runtime = {'bonds': [{'iface': 'bond0', 'members': [
        {'tunnel_iface': 'gre-mdm', 'physical': {'uid': 'mdm-2'}}]}]}
    resolved = bond_config.resolve(bonds, rules, runtime, devices)
    first, second = resolved[0]['criteria']
    check(state == 'ok' and bonds[0]['operating_mode'] == 'dynamic',
          'configured dynamic mode is the boolean policy value')
    check(first['expected_members'][0]['physical_uid'] == 'ethernet-wan',
          'disconnected Ethernet remains expected even when not attached')
    check(first['matched_member_count'] == 0 and second['matched_member_count'] == 1,
          'runtime attachment remains distinct from configured expectation')
    check(resolved[0]['association']['state'] == 'candidate',
          'single bond association is a candidate, never claimed verified')


def test_carrier_diagnostics_and_empty_sim():
    print('test_carrier_diagnostics_and_empty_sim')
    criterion = 'carrid|roughly contains|AT&T%type|is|mdm%service_type|is|LTE'
    state, bonds = bond_config.normalize_config([{
        '_id_': 'bond-1', 'dynamic_weight': False,
        'members': [{'trigger_string': criterion, 'weight': 40}]}])
    devices = {
        'mdm-att': _wan('mdm', 'att', 'AT&T Mobility', 'LTE'),
        'mdm-other': _wan('mdm', 'other', 'Verizon', 'LTE'),
        'mdm-no-sim': {'info': {'type': 'mdm', 'service_type': 'LTE'},
                       'status': {}, 'diagnostics': {'CARRID': 'AT&T',
                                                      'NOSIM': 'TRUE'}},
        'mdm-unknown': _wan('mdm', 'unknown')}
    resolved = bond_config.resolve(bonds, [], {'bonds': []}, devices)
    item = resolved[0]['criteria'][0]
    check(state == 'ok' and item['form'] == 'carrier',
          'carrier/service-type expression normalized')
    check([x['physical_uid'] for x in item['expected_members']] == ['mdm-att'],
          'CARRID carrier matching excludes other carriers and empty SIM')
    check(item['expected_resolution'] == 'matched',
          'known match retained despite additional unknown WAN identity')


def test_wbond_membership_journal():
    print('test_wbond_membership_journal')
    ts = 1796140000
    sink = journal.Journal(ts-60, ts+300)
    def obs(t, members):
        return {'collected_ts': t, 'wbond': [{
            'iface': 'bond0', 'link_state': 'up',
            'members': [{'member_uid': uid, 'attach_state': 'attached'}
                        for uid in members]}]}
    sink.add(obs(ts, ['member-a']))
    sink.add(obs(ts+60, ['member-a', 'member-b']))
    sink.add({'collected_ts': ts+80})  # failed/absent WBOND data
    sink.add(obs(ts+120, ['member-a']))
    kinds = [entry['kind'] for entry in sink.result({'truncated': False})['entries']]
    check(kinds.count('bond_member_appeared') == 1,
          'new runtime WBOND member recorded once')
    check(kinds.count('bond_member_disappeared') == 1,
          'removed runtime member recorded once, missing read does not remove')
    check('bond_member' not in kinds,
          'membership differences are not misreported as attachment transitions')


def test_bond_configuration_version_events():
    print('test_bond_configuration_version_events')
    ts = 1796140000
    sink = journal.Journal(ts-60, ts+300)
    before = {'config_id': 'bond-1', 'name': 'Business Bond',
              'operating_mode': 'static', 'criteria': []}
    after = dict(before, operating_mode='dynamic')
    sink.merge_bond_config_versions([
        {'version': 1, 'ts': ts, 'payload': {'bonds': [before]}},
        {'version': 2, 'ts': ts+60, 'payload': {'bonds': [after]}}])
    entries = sink.result({'truncated': False})['entries']
    changes = [e for e in entries if e['kind'] == 'bond_config_change']
    check(len(changes) == 1 and changes[0]['subject'] == 'Business Bond',
          'retained WBOND policy versions yield one named change event')
    check(changes[0]['details']['previous_mode'] == 'static' and
          changes[0]['details']['current_mode'] == 'dynamic',
          'configuration journal preserves old and new mode values')
    sink.merge_bond_config_versions([
        {'version': 1, 'ts': ts, 'payload': {'bonds': [before]}}])
    check(len(sink.result({'truncated': False})['entries']) == 1,
          'first retained config version is not a fabricated change')


TESTS = [test_configuration_membership_independent_of_runtime,
         test_carrier_diagnostics_and_empty_sim,
         test_wbond_membership_journal,
         test_bond_configuration_version_events]
