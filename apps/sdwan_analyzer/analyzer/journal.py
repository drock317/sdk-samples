"""Read-only Recent Changes & Events reducer over persisted observations.

All events are evidence-labelled. NCOS steering events carry their native epoch;
WAN and WBOND transitions describe differences between successful observations,
not the exact moment of a network change. No router polling or writes.
Python 3.8 compatible; bounded memory and per-request scans owned by service.
"""
MAX_JOURNAL_EVENTS = 150
MAX_RESPONSE_EVENTS = 30
WINDOW_S = 86400
MAX_TRANSITION_GAP_S = 7200
MIN_WEIGHT_STEP = 15  # reported control-weight units, not traffic percentages

CHANGE_LABELS = {
    'rule_added': 'Steering rule appeared',
    'rule_removed': 'Steering rule disappeared',
    'rule_priority_changed': 'Rule priority changed',
    'wan_selector_changed': 'WAN selector changed',
    'wan_selector_priority_changed': 'WAN selector priority changed',
    'traffic_class_changed': 'Traffic class changed',
    'destination_criterion_added': 'Destination criterion added',
    'destination_criterion_removed': 'Destination criterion removed',
    'algorithm_changed': 'Steering algorithm changed',
    'failover_changed': 'Failover setting changed',
    'reset_existing_flow_changed': 'Reset-existing-flow setting changed',
    'source_lans_changed': 'Source LANs changed',
    'excluded_lans_changed': 'Excluded LANs changed',
    'compiled_child_count_changed': 'Compiled rule branches changed',
    'definition_changed': 'Steering definition changed',
    'definition_field_changed': 'Steering definition field changed',
}


def _valid_ts(v):
    return (isinstance(v, (int, float)) and not isinstance(v, bool)
            and v == v and v > 0)


def _value(v):
    return str(v)[:128] if v is not None else None


def _weight_number(value):
    if isinstance(value, bool) or not isinstance(value, (float, int)):
        return None
    if value != value or abs(value) > 1000000:
        return None
    return value


def _weight_text(value):
    return str(int(value)) if float(value).is_integer() else str(value)


class Journal(object):
    """One sink for the bounded history scan; no full observations retained."""

    def __init__(self, start_ts, end_ts):
        self.start_ts = start_ts
        self.end_ts = end_ts
        self._events = []
        self._seen = set()
        self._discarded = 0
        self._wan_prev = {}
        self._bond_prev = {}
        self._member_prev = {}
        self._observed_bonds = {}
        self._weight_prev = {}
        self._config_prev = None
        self._config_transitions = []
        self.latest_ncos_event = None

    def _add(self, entry, key):
        ts = entry.get('timestamp')
        if not _valid_ts(ts) or not self.start_ts <= ts <= self.end_ts:
            return
        if key in self._seen:
            return
        self._seen.add(key)
        self._events.append(entry)
        if len(self._events) > MAX_JOURNAL_EVENTS:
            oldest = min(range(len(self._events)),
                         key=lambda i: self._events[i]['timestamp'])
            self._events.pop(oldest)
            self._discarded += 1

    def add(self, obs):
        ts = obs.get('collected_ts')
        if not _valid_ts(ts):
            return
        self._add_steering_events(obs.get('steering_events'), ts, 'metric_ts')
        # The version store reuses IDs on policy reversions (A -> B -> A).
        # Saved observation references preserve the actual sequence.
        ref = (obs.get('config_versions') or {}).get('wan_bonding_config')
        if isinstance(ref, dict) and isinstance(ref.get('version'), int):
            observed = ref['version']
            if (self._config_prev and self._config_prev[0] != observed and
                    ref.get('attribution') == 'read'):
                self._config_transitions.append({
                    'from_version': self._config_prev[0],
                    'to_version': observed,
                    'previous_observed_ts': self._config_prev[1],
                    'detected_ts': ts})
            self._config_prev = (observed, ts)

        wan = obs.get('wan')
        if isinstance(wan, dict) and isinstance(wan.get('paths'), list):
            for rec in wan['paths']:
                if not isinstance(rec, dict):
                    continue
                uid = rec.get('uid')
                cls = rec.get('object_class')
                state = rec.get('connection_state')
                if not uid or not state or state == 'unknown':
                    continue
                if cls not in ('physical', 'sdwan', 'wbond'):
                    continue
                old = self._wan_prev.get(uid)
                if old and old[0] != state:
                    self._transition('wan_state', uid, old, state, ts,
                                     'WAN state: {} → {}'.format(old[0], state),
                                     {'uid': uid, 'object_class': cls})
                self._wan_prev[uid] = (state, ts)

        bonds = obs.get('wbond')
        if isinstance(bonds, list):
            seen_members = set()
            seen_bonds = set()
            for bond in bonds:
                if not isinstance(bond, dict) or not bond.get('iface'):
                    continue
                iface = bond['iface']
                seen_bonds.add(iface)
                state = bond.get('link_state')
                if state and state != 'unknown':
                    old = self._bond_prev.get(iface)
                    if old and old[0] != state:
                        self._transition('bond_state', iface, old, state, ts,
                            'Bond link: {} → {}'.format(old[0], state),
                            {'bond_interface': iface})
                    self._bond_prev[iface] = (state, ts)
                for member in bond.get('members') or []:
                    if not isinstance(member, dict):
                        continue
                    mid = member.get('member_uid') or member.get('tunnel_iface')
                    state = member.get('attach_state')
                    if not mid or not state or state == 'unknown':
                        continue
                    key = (iface, mid)
                    seen_members.add(key)
                    old = self._member_prev.get(key)
                    if old is None and iface in self._observed_bonds:
                        self._add({
                            'timestamp': ts, 'kind': 'bond_member_appeared',
                            'source': 'Observed', 'subject': _value(mid),
                            'summary': 'WBOND member appeared',
                            'time_semantics': 'between_observations',
                            'details': {'bond_interface': iface,
                                        'member_uid': mid,
                                        'detected_ts': ts,
                                        'previous_observed_ts': self._observed_bonds[iface]}
                        }, ('member_appeared', iface, mid, ts))
                    if old and old[0] != state:
                        self._transition('bond_member', _value(mid), old,
                            state, ts, 'Attachment: {} → {}'.format(old[0], state),
                            {'bond_interface': iface, 'member_uid': mid})
                    self._member_prev[key] = (state, ts)
                # Material changes in reported member control weights are
                # observable operational changes, not NCOS steering events.
                # Produce at most ONE adjustment entry per bond/observation;
                # never derive "traffic percentage" from these weights.
                before = self._weight_prev.get(iface)
                current = {}
                for member in bond.get('members') or []:
                    if not isinstance(member, dict):
                        continue
                    mid = member.get('member_uid') or member.get('tunnel_iface')
                    if not mid:
                        continue
                    dl = member.get('current_download_weight')
                    ul = member.get('current_upload_weight')
                    if (_weight_number(dl) is not None or
                            _weight_number(ul) is not None):
                        current[str(mid)] = {
                            'download': _weight_number(dl),
                            'upload': _weight_number(ul)}
                if current:
                    if before and 0 < ts - before[0] <= MAX_TRANSITION_GAP_S:
                        shifts = []
                        for mid in sorted(set(before[1]) & set(current)):
                            for direction in ('download', 'upload'):
                                old = before[1][mid].get(direction)
                                new = current[mid].get(direction)
                                if old is not None and new is not None and (
                                        abs(new-old) >= MIN_WEIGHT_STEP):
                                    shifts.append((mid, direction, old, new))
                        if shifts:
                            directions = sorted(set(change[1] for change in shifts))
                            direction_label = (directions[0] if len(directions) == 1
                                               else 'download/upload')
                            member_count = len(set(change[0] for change in shifts))
                            self._add({
                                'timestamp': ts, 'kind': 'bond_weight_adjustment',
                                'source': 'Observed', 'subject': iface,
                                'summary': 'WBOND {} weights changed ({} {})'.format(
                                    direction_label, member_count,
                                    'member' if member_count == 1 else 'members'),
                                'time_semantics': 'between_observations',
                                'details': {
                                    'bond_interface': iface,
                                    'previous_observed_ts': before[0],
                                    'detected_ts': ts,
                                    'changed_members': [{
                                        'member_uid': mid, 'direction': direction,
                                        'previous': old, 'current': new}
                                        for mid, direction, old, new in shifts],
                                    'weight_units': 'NCOS control weights, not traffic percentages',
                                    'across_gap': False}
                            }, ('weight', iface, ts))
                    self._weight_prev[iface] = (ts, current)
            # Compare membership only for bonds present in both observations.
            # A missing or failed WBOND read must never create removals.
            for key in list(self._member_prev):
                iface, mid = key
                if iface not in seen_bonds or key in seen_members:
                    continue
                last_seen = self._member_prev[key]
                if 0 < ts - last_seen[1] <= MAX_TRANSITION_GAP_S:
                    self._add({
                        'timestamp': ts, 'kind': 'bond_member_disappeared',
                        'source': 'Observed', 'subject': _value(mid),
                        'summary': 'WBOND member no longer reported',
                        'time_semantics': 'between_observations',
                        'details': {'bond_interface': iface, 'member_uid': mid,
                                    'previous_observed_ts': last_seen[1],
                                    'detected_ts': ts}
                    }, ('member_disappeared', iface, mid, ts))
                del self._member_prev[key]
            self._observed_bonds = {iface: ts for iface in seen_bonds}

    def _add_steering_events(self, events, collected_ts, timestamp_field):
        """Merge raw latest-cache and compact stored NCOS events by native epoch.

        The old snapshot contains `epoch` and stored compact observations
        contain `metric_ts`. Both refer to the same original NCOS event
        time; never substitute the collection time for the event timestamp.
        """
        for ev in events or []:
            if not isinstance(ev, dict):
                continue
            native = ev.get(timestamp_field)
            if not _valid_ts(native):
                continue
            name = _value(ev.get('steering_rule')) or 'Unnamed rule'
            before = _value(ev.get('wan_from'))
            after = _value(ev.get('wan_to'))
            reason = _value(ev.get('reason'))
            label = ('Steering path: {} → {}'.format(
                before or 'None', after or 'None')
                if before != after else 'Steering event reported')
            if reason and reason.lower().startswith('register policy'):
                label = 'Policy registered'
            entry = {
                'timestamp': native, 'detected_ts': collected_ts,
                'kind': 'steering_event', 'source': 'NCOS',
                'subject': name, 'summary': label,
                'details': {'reason': reason, 'from': before, 'to': after,
                            'flows_moved': ev.get('total_flows_moved'),
                            'reported_at': native, 'collected_at': collected_ts},
                'time_semantics': 'ncos_event_time'}
            key = ('ncos', name, native, reason,
                   ev.get('wan_from_uid'), ev.get('wan_to_uid'))
            if self.latest_ncos_event is None or native > self.latest_ncos_event['timestamp']:
                self.latest_ncos_event = entry
            self._add(entry, key)

    def add_current_events(self, events, collected_ts):
        """Include latest cached NCOS events without polling the router.

        Also expose the most recent event (even when older than this window)
        as explicitly *out-of-window* context, never as a recent change.
        """
        self._add_steering_events(events, collected_ts, 'epoch')

    def _transition(self, kind, subject, before, after, ts, summary, extra):
        gap = ts - before[1]
        if gap <= 0:
            return
        details = dict(extra)
        details.update({'previous': before[0], 'current': after,
                        'previous_observed_ts': before[1],
                        'detected_ts': ts, 'gap_s': gap,
                        'across_gap': gap > MAX_TRANSITION_GAP_S})
        self._add({
            'timestamp': ts, 'kind': kind, 'source': 'Observed',
            'subject': _value(subject), 'summary': summary,
            'details': details,
            'time_semantics': 'between_observations'
        }, (kind, subject, before[0], after, ts))

    def merge_definition_changes(self, response):
        for transition in response.get('transitions') or []:
            ts = transition.get('detected_ts')
            if not _valid_ts(ts):
                continue
            for idx, ev in enumerate(transition.get('events') or []):
                kind = ev.get('change_type') or 'definition_changed'
                name = _value(ev.get('rule_name')) or 'Steering definition'
                self._add({
                    'timestamp': ts, 'kind': 'definition_change',
                    'source': 'Observed definition',
                    'subject': name,
                    'summary': CHANGE_LABELS.get(kind, kind.replace('_', ' ')),
                    'time_semantics': 'between_observations',
                    'details': {
                        'change_type': kind, 'field': ev.get('field'),
                        'previous': ev.get('previous'),
                        'current': ev.get('current'),
                        'previous_observed_ts': ev.get('previous_observed_ts'),
                        'detected_ts': ts,
                        'derived_from': ev.get('derived_from'),
                        'identity_confidence': ev.get('identity_confidence'),
                        'from_version': ev.get('from_version'),
                        'to_version': ev.get('to_version')}
                }, ('def', ev.get('from_version'), ev.get('to_version'),
                    kind, ev.get('rule_key'), idx))

    def merge_bond_config_versions(self, versions):
        """Resolve observed version transitions using retained policy payloads.

        Version first-seen timestamps alone cannot describe reversions:
        ConfigVersionStore reuses retained version IDs for A -> B -> A.
        """
        by_version = {v.get('version'): v.get('payload')
                      for v in (versions or []) if isinstance(v, dict)}
        for change in self._config_transitions:
            before_payload = by_version.get(change['from_version'])
            after_payload = by_version.get(change['to_version'])
            if not isinstance(before_payload, dict) or not isinstance(after_payload, dict):
                continue
            old_bonds = before_payload.get('bonds') or []
            new_bonds = after_payload.get('bonds') or []
            old_map = {b.get('config_id'): b for b in old_bonds
                       if isinstance(b, dict) and b.get('config_id')}
            new_map = {b.get('config_id'): b for b in new_bonds
                       if isinstance(b, dict) and b.get('config_id')}
            for bond_id in sorted(set(old_map) | set(new_map)):
                before = old_map.get(bond_id)
                after = new_map.get(bond_id)
                if before == after:
                    continue
                kind = ('added' if before is None else
                        'removed' if after is None else 'changed')
                name = (after or before).get('name') or bond_id
                self._add({
                    'timestamp': change['detected_ts'], 'kind': 'bond_config_change',
                    'source': 'Observed configuration', 'subject': _value(name),
                    'summary': 'WBOND configuration ' + kind,
                    'time_semantics': 'between_observations',
                    'details': {
                        'bond_config_id': bond_id, 'change': kind,
                        'previous_mode': before.get('operating_mode') if before else None,
                        'current_mode': after.get('operating_mode') if after else None,
                        'previous_criteria': before.get('criteria') if before else None,
                        'current_criteria': after.get('criteria') if after else None,
                        'previous_observed_ts': change['previous_observed_ts'],
                        'detected_ts': change['detected_ts'],
                        'from_version': change['from_version'],
                        'to_version': change['to_version']}
                }, ('bond_cfg', bond_id, change['detected_ts'],
                    change['from_version'], change['to_version']))

    def result(self, scan, limit=MAX_RESPONSE_EVENTS):
        # Most recent first. Same-timestamp items retain original source order.
        items = sorted(self._events, key=lambda e: e['timestamp'], reverse=True)
        counts = {}
        for entry in items:
            counts[entry['kind']] = counts.get(entry['kind'], 0) + 1
        return {
            'schema_version': 1,
            'window': scan,
            'event_counts': counts,
            'recorded_observations': scan.get('observations_scanned', 0),
            'entries': items[:limit],
            'count_returned': min(limit, len(items)),
            'events_truncated': len(items) > limit or self._discarded > 0,
            'last_ncos_event': (
                self.latest_ncos_event if self.latest_ncos_event and
                self.latest_ncos_event['timestamp'] < self.start_ts else None),
            'coverage_partial': bool(scan.get('truncated') or
                                     scan.get('skipped_lines')),
            'notes': [
                'NCOS events retain the native event epoch; collection may occur later.',
                'Observed state and definition changes occurred between successful observations, not at an exact instant.',
                'Only stored records inside the scanned history window are used; the scan is bounded.',
            ],
        }
