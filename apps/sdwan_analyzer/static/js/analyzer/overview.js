/* SD-WAN Analyzer Overview: read-only cached NCOS telemetry and history.
 * Uses the established template and analyzer helpers. Never calls NCOS directly.
 * Unsupported values remain absent; no site-wide steering preference is inferred.
 */
(function (root) {
    'use strict';
    var A = root.SdwanApi, S = root.SdwanSeries, F = root.SdwanFormat, U = root.SdwanUi;
    var h = U.h;
    var COLORS = ['#1174e6', '#229cbe', '#8750dc', '#d84294', '#248861', '#e58b27'];
    var RANGES = [{v: '3600', label: '1h'}, {v: '21600', label: '6h'},
                  {v: '86400', label: '24h'}, {v: '604800', label: '7d'}];
    var MAX_CHART_SERIES = 8; // bounded WBOND + runtime members
    function txt(v, fallback) { return v === null || v === undefined || v === '' ? (fallback || 'Unavailable') : String(v); }
    function number(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
    function time(v) { return number(v) !== null && v > 0 ? F.dateTime(v) : 'Time unavailable'; }
    function clock12(ts, includeYear) {
        if (number(ts) === null || ts <= 0) { return 'Unavailable'; }
        var opts = {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true};
        if (includeYear) { opts.year = 'numeric'; }
        return new Date(ts * 1000).toLocaleString('en-US', opts);
    }
    function countText(meta) {
        if (!meta || number(meta.observations_today) === null) { return 'Today’s observations: unavailable'; }
        return 'Today’s observations: ' + (meta.count_complete ? '' : 'at least ') +
            meta.observations_today.toLocaleString('en-US') + (meta.count_complete ? '' : ' (partial count)');
    }
    function stateLabel(v) { return v === 'connected' || v === 'up' || v === 'active' ? 'Connected' : txt(v, 'Unknown'); }
    function child(el, nodes) { (nodes || []).forEach(function (n) { el.appendChild(n); }); return el; }
    function cell(v, className) { return h('td', {class: className || '', text: txt(v, '—')}); }
    function heading(label, extra) { return h('div', {class: 'ov-heading'}, [h('span', {text: label}), extra || null]); }
    function panel(label, body, action) { return h('section', {class: 'ov-panel'}, [heading(label, action), h('div', {class: 'ov-panel-body'}, [body])]); }
    function stat(label, value, sub, glyph) { return h('div', {class: 'ov-stat'}, [
        h('div', {class: 'ov-stat-head'}, [
            h('span', {class: 'ov-stat-icon', 'aria-hidden': 'true'}, [h('i', {class: 'fas fa-' + glyph})]),
            h('p', {class: 'ov-stat-label', text: label})]),
        h('p', {class: 'ov-stat-value', text: txt(value, '—')}),
        h('p', {class: 'ov-stat-sub'}, Array.isArray(sub) ? sub : [document.createTextNode(sub || '')])]); }
    function coloredCount(n, label, cls) { return h('span', {class: 'ov-count-' + cls, text: n + ' ' + label}); }
    function storageKey(snap) {
        var name = (snap.system_summary || {}).router_name || 'unknown';
        return 'sdwan_analyzer_overview_hidden_v1:' + encodeURIComponent(name);
    }
    function safeHidden(key) {
        try { var raw = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(raw) ? raw.filter(function (x) { return typeof x === 'string'; }) : []; }
        catch (_) { return []; }
    }
    function makePopover(title, rows, note) {
        var content = h('div', {class: 'ov-popover', role: 'region', 'aria-label': title, hidden: true},
            [h('strong', {class: 'ov-popover-title', text: title})]);
        rows.forEach(function (r) {
            if (r[1] !== null && r[1] !== undefined && r[1] !== '') {
                content.appendChild(h('div', {class: 'ov-popover-row'}, [
                    h('span', {text: r[0]}), h('code', {text: String(r[1])})]));
            }
        });
        if (note) { content.appendChild(h('p', {class: 'ov-muted', text: note})); }
        return content;
    }
    // Portals escape per-card stacking contexts; anchor position is viewport-relative.
    function closePopovers(except) {
        document.querySelectorAll('.ov-popover:not([hidden])').forEach(function (p) {
            if (p === except) { return; }
            p.hidden = true;
            if (p._ovTrigger) { p._ovTrigger.setAttribute('aria-expanded', 'false'); }
        });
    }
    function positionPopover(btn, popup) {
        var anchor = btn.getBoundingClientRect(), margin = 10, gap = 8;
        var width = Math.min(350, window.innerWidth - margin * 2);
        popup.style.width = width + 'px';
        popup.style.maxWidth = width + 'px';
        var height = popup.getBoundingClientRect().height;
        var left, top;
        if (btn.classList.contains('ov-rule-info') &&
            (anchor.right + gap + width <= window.innerWidth-margin ||
             anchor.left-gap-width >= margin)) {
            left = anchor.right+gap+width <= window.innerWidth-margin ?
                anchor.right+gap : anchor.left-gap-width;
            top = anchor.top+anchor.height/2-height/2;
        } else {
            left = anchor.left+anchor.width/2-width/2;
            var below=anchor.bottom+gap, above=anchor.top-height-gap;
            top = below+height <= window.innerHeight-margin ? below :
                above >= margin ? above :
                anchor.top+anchor.height/2-height/2;
        }
        popup.style.left=Math.max(margin,Math.min(left,window.innerWidth-width-margin))+'px';
        popup.style.top=Math.max(margin,Math.min(top,window.innerHeight-height-margin))+'px';
    }
    function attachPopover(btn, popup, hover) {
        popup._ovTrigger = btn;
        btn.setAttribute('aria-expanded', 'false');
        function toggle(opening) {
            if (opening) {
                closePopovers(popup);
                if (!popup.classList.contains('ov-portal')) {
                    popup.classList.add('ov-portal');
                    document.body.appendChild(popup);
                }
            }
            popup.hidden = !opening;
            btn.setAttribute('aria-expanded', String(opening));
            if (opening) { positionPopover(btn, popup); }
        }
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            toggle(popup.hidden);
        });
        btn.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') { toggle(false); btn.focus(); }
        });
        if (hover) {
            var hideTimer = null;
            function cancelHide() { if (hideTimer !== null) { clearTimeout(hideTimer); hideTimer = null; } }
            function soonHide() { cancelHide(); hideTimer = setTimeout(function () { toggle(false); }, 160); }
            btn.addEventListener('mouseenter', function () { cancelHide(); toggle(true); });
            btn.addEventListener('mouseleave', soonHide);
            popup.addEventListener('mouseenter', cancelHide);
            popup.addEventListener('mouseleave', soonHide);
        }
        btn._ovPosition = function () { if (!popup.hidden) { positionPopover(btn, popup); } };
    }
    document.addEventListener('click', function (e) {
        document.querySelectorAll('.ov-popover:not([hidden])').forEach(function (p) {
            if (!p.contains(e.target) && p._ovTrigger !== e.target &&
                !(p._ovTrigger && p._ovTrigger.contains(e.target))) { closePopovers(); }
        });
    });
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            document.querySelectorAll('.ov-popover:not([hidden])').forEach(function (p) {
                if (p._ovTrigger) { p._ovTrigger.focus(); }
            });
            closePopovers();
        }
    });
    window.addEventListener('resize', function () {
        document.querySelectorAll('.ov-popover:not([hidden])').forEach(function (p) {
            if (p._ovTrigger && p._ovTrigger.isConnected) { positionPopover(p._ovTrigger, p); }
            else { p.hidden = true; }
        });
    });
    window.addEventListener('scroll', function () { closePopovers(); }, true);
    function bondHealth(b) {
        var ob = b.observed || {}, state = String(ob.link_state || '').toLowerCase();
        var members = validArray(b.members);
        if (['down', 'failed', 'error', 'disconnected'].indexOf(state) !== -1) {
            return {kind: 'down', text: 'Down', reason: 'NCOS reports bond link state: ' + ob.link_state};
        }
        if (state !== 'up' && state !== 'active' && state !== 'connected') {
            return {kind: 'unknown', text: txt(ob.link_state, 'Unknown'), reason: 'Bond state is not verified'};
        }
        var affected = members.filter(function (m) {
            var o = m.observed || {}, a = String(o.link_attach_state || '').toLowerCase();
            var link = String(o.link_state || '').toLowerCase();
            return (a && a !== 'attached') || ['down','failed','disconnected'].indexOf(link) !== -1 ||
                o.has_loss === true;
        });
        if (affected.length) {
            return {kind: 'degraded', text: 'Degraded',
                reason: affected.length + ' member(s) report attachment, link or loss issues',
                affected: affected};
        }
        if (!members.length || members.some(function (m) { return !((m.observed || {}).link_attach_state); })) {
            return {kind: 'unknown', text: 'State unverified', reason: 'Member attachment state is not fully reported'};
        }
        return {kind: 'active', text: 'Active', reason: null};
    }
    function criterionLabel(c) {
        if(c.form==='profile')return txt(c.profile_name,'WAN profile');
        if(c.form==='type')return c.type_value==='ethernet'?'Ethernet':txt(c.type_value,'WAN type');
        if(c.form==='carrier'){
            var parts={};
            String(c.trigger_string||'').split('%').forEach(function(clause){
                var p=clause.split('|');parts[p[0]]=p.slice(2).join('|');
            });
            var carrier=parts.carrid||'Carrier', key=carrier.toLowerCase();
            var names={'att':'AT&T','at&t':'AT&T','tmo':'T-Mobile','tmobile':'T-Mobile','t-mobile':'T-Mobile','vzw':'Verizon','verizon':'Verizon'};
            return (names[key]||carrier)+(parts.service_type?' '+parts.service_type:'');
        }
        return 'Unresolved WAN selection';
    }
    function missingCriteria(policy){
        return validArray(policy && policy.criteria).filter(function(c){
            return c.expected_resolution==='no_matching_wan' ||
                (c.expected_resolution==='unresolved' && !validArray(c.expected_members).length);
        });
    }
    function validArray(v) { return Array.isArray(v) ? v : []; }
    function icon(kind) { return kind === 'ethernet' ? '▣' : kind === 'cellular' ? '▥' : kind === 'wbond' ? '↗' : '◇'; }
    function maybeStatus(d) { return d && d.connection_state ? d.connection_state : 'unknown'; }
    /* Identity helpers: every name, SIM and failure fact comes from the shared backend
     * WAN identity layer (analyzer/wan_identity.py); nothing is classified here. */
    function simPlacement(p) {
        var id = p && p.identity;
        if (!id || !id.sim_presence || id.sim_presence === 'not_applicable') { return 'Not applicable'; }
        var slot = id.sim_type === 'esim' ? 'eSIM' : txt(id.sim_slot, 'slot not reported');
        var pres = id.sim_presence === 'empty' ? 'empty' : id.sim_presence === 'present' ? 'present' : 'presence unknown';
        return slot + ' (' + pres + ')';
    }
    function pathState(p) {
        var o = p.observed || {}, s = stateLabel(o.connection_state);
        return o.operational_state === 'inactive' && o.failure_reason ? s + ' — ' + o.failure_reason : s;
    }
    function wanRef(identity, raw) { return identity && identity.resolved && identity.display_name ? identity.display_name : raw; }

    function Overview(mount) {
        this.mount = mount; this.token = 0; this.chartToken = 0;
        this.snapshot = null; this.topology = null; this.wbond = null; this.wbondConfig = null; this.dayMeta = null;
        this.journal = null; this.journalError = null; this.journalHours = 6;
        this.journalToken = 0;
        this.range = '86400'; this.activeUid = null; this.series = []; this.chartZoom = 1; this.chartView = null; this.chartFit = null; this.chartDirection = 'rx';
        this.hiddenKey = null; this.hiddenUids = [];
        this._topologyObserver = null;
        this._build(); this.reload();
    }
    Overview.prototype._build = function () {
        var self = this;
        this.context = h('div', {class: 'ov-toolbar-left'});
        this.chartRange = h('select', {class: 'form-select', id:'ov-chart-time-range',
            'aria-label': 'Interface throughput history time range'});
        RANGES.forEach(function (r) { self.chartRange.appendChild(h('option', {value: r.v, text: r.label})); });
        this.chartRange.value = this.range;
        this.chartRange.addEventListener('change', function () {
            self.range = self.chartRange.value;
            self.chartZoom = 1; self.chartView = null; self.chartFit = null;
            self.loadChart();
        });
        this.refresh = U.button('Refresh', function () { self.reload(); });
        this.autoRefresh=h('input',{type:'checkbox','aria-label':'Auto refresh'});
        this.autoRefresh.addEventListener('change',function(){self._scheduleRefresh();});
        this.autoLabel=h('label',{class:'ov-auto-refresh'},[this.autoRefresh,h('span',{class:'ov-switch-track','aria-hidden':'true'}),h('span',{text:'Auto refresh'})]);
        this.nextRefresh=h('span',{class:'ov-next-refresh',hidden:true,'aria-live':'polite'});
        this.autoRefreshGroup=h('div',{class:'ov-auto-group'},[this.autoLabel,this.nextRefresh]);
        this.refresh.classList.add('ov-refresh-pill');
        this.toolbar = h('div', {class: 'ov-toolbar'}, [this.context,
            h('div', {class: 'ov-toolbar-right'}, [this.autoRefreshGroup,this.refresh])]);
        this.stats = h('div', {class: 'ov-summary'});
        this.topSection = h('div', {class: 'ov-top-section'});
        this.main = h('div', {class: 'ov-analysis-columns'});
        this.bottom = h('div', {class: 'ov-legacy-bottom', hidden:true});
        this.status = h('p', {class: 'ov-error', 'aria-live': 'polite', hidden: true});
        this.mount.classList.add('sa-overview');
        child(this.mount, [this.toolbar, this.status, this.stats, this.topSection, this.main, this.bottom]);
    };
    Overview.prototype._scheduleRefresh = function () {
        var self=this, generation=(this.refreshGeneration || 0)+1;
        this.refreshGeneration=generation;
        clearTimeout(this.refreshTimer);
        function active(){return generation===self.refreshGeneration &&
            self.autoRefresh.checked && self.mount.isConnected;}
        this.nextRefresh.hidden=!this.autoRefresh.checked;
        if(!active())return Promise.resolve();
        this.nextRefresh.textContent='Checking schedule…';
        function arm(delay, retry){
            if(!active())return;
            self.refreshTimer=setTimeout(function(){
                if(!active())return;
                if(retry || self.refresh.disabled){self._scheduleRefresh();return;}
                self.nextRefresh.textContent='Refreshing…';
                self.reload();
            },delay*1000);
        }
        return A.getJson('api/health').then(function(r){
            if(!active())return;
            // /api/health aliases /api/status; schedule is nested in collectors.
            var health=(r.data || {}).collectors || {};
            var now=number(r.serverTs),next=number(health.next_scheduled_ts);
            if(now===null)now=Date.now()/1000;
            if(next===null){
                self.nextRefresh.textContent='Schedule unavailable · retry in 30s';
                arm(30,true);return;
            }
            // If a scheduled collection is still running, recheck its deadline
            // rather than skipping a complete collection interval.
            var delay=Math.max(3,next-now+3);
            var target=now+delay;
            self.nextRefresh.textContent='Next refresh: '+new Date(target*1000)
                .toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true});
            arm(delay,false);
        }).catch(function(){
            if(!active())return;
            self.nextRefresh.textContent='Schedule unavailable · retry in 30s';
            arm(30,true);
        });
    };
    Overview.prototype.reload = function () {
        if(this.refresh.disabled)return;
        clearTimeout(this.refreshTimer);
        this.refreshGeneration=(this.refreshGeneration || 0)+1;
        if(this.autoRefresh.checked)this.nextRefresh.textContent='Refreshing…';
        var self = this, token = ++this.token;
        ++this.journalToken; // invalidate any older window-specific request
        this.refresh.disabled = true;
        this.status.hidden = true;
        this.status.textContent = '';
        Promise.all([
            A.getJson('api/snapshot'), A.getJson('api/analytics/topology'),
            A.getJson('api/analytics/wbond'),
            A.getJson('api/analytics/overview_meta').catch(function () { return {data: null}; }),
            A.getJson('api/analytics/wbond_config').catch(function () { return {data: null}; })
        ]).then(function (r) {
            if (token !== self.token) { return; }
            self.snapshot = r[0].data || {};
            self.topology = r[1].data || {};
            self.wbond = r[2].data || {};
            self.dayMeta = r[3].data;
            self.wbondConfig = r[4].data;
            self.journal = null; self.journalError = null;
            var key = storageKey(self.snapshot);
            if (self.hiddenKey !== key) { self.hiddenKey = key; self.hiddenUids = safeHidden(key); }
            self._render(); self.loadChart(); self._loadJournal();
        }).catch(function (err) {
            if (token !== self.token) { return; }
            self.status.hidden = false;
            self.status.textContent = 'Overview unavailable: ' + A.describe(err);
            U.clear(self.stats); U.clear(self.topSection); U.clear(self.main); U.clear(self.bottom);
            self.main.appendChild(U.statePanel('error', 'Could not load the overview',
                A.describe(err), U.button('Retry', function () { self.reload(); })));
        }).then(function () { if (token === self.token) { self.refresh.disabled = false; self._scheduleRefresh(); } });
    };
    // The tile preference is deliberately separate from topology, SWANS and
    // throughput. A hidden entry must never make an active link disappear.
    Overview.prototype._visiblePhysical = function () {
        var hidden = this.hiddenUids || [];
        return validArray((this.topology || {}).physical).filter(function (p) {
            return hidden.indexOf(p.uid) === -1;
        });
    };
    Overview.prototype._setWanVisible = function (uid, visible) {
        if (!uid) { return; }
        this.hiddenUids = this.hiddenUids.filter(function (x) { return x !== uid; });
        if (!visible) { this.hiddenUids.push(uid); }
        try { localStorage.setItem(this.hiddenKey, JSON.stringify(this.hiddenUids)); } catch (_) {}
        // Replace the KPI only; preserve the menu's open state and leave the
        // topology, path status and historical chart untouched.
        var oldTile = this.stats.firstChild, open = !!(oldTile &&
            oldTile.querySelector('details[open]'));
        if (oldTile) { this.stats.replaceChild(this._physicalTile(open), oldTile); }
    };
    Overview.prototype._physicalTile = function (keepOpen) {
        var self = this, all = validArray((this.topology || {}).physical),
            visible = this._visiblePhysical();
        var connected = visible.filter(function(p) {
            return maybeStatus(p.observed) === 'connected';
        }).length;
        var counts = [coloredCount(connected,'connected','good')];
        if (all.length - visible.length) {
            counts.push(document.createTextNode(' · ' +
                (all.length - visible.length) + ' hidden'));
        }
        var tile = stat('Physical WANs', visible.length, counts, 'broadcast-tower');
        tile.classList.add('ov-physical-tile');
        var details = h('details',{class:'ov-wan-picker'});
        if (keepOpen) {details.open=true;}
        var summary = h('summary',{class:'ov-wan-picker-trigger',
            title:'Select WANs included in the Physical WAN tile',
            'aria-label':'Manage Physical WAN tile count'},[
                h('i',{class:'fas fa-cog','aria-hidden':'true'})
            ]);
        var menu = h('div',{class:'ov-wan-picker-menu'},[
            h('strong',{text:'Physical WAN tile'}),
            h('p',{class:'ov-muted',text:
                'Choose interfaces counted in this tile. Topology, SWANS and throughput stay unchanged.'})
        ]);
        all.forEach(function(p){
            var checkbox=h('input',{type:'checkbox','aria-label':
                'Include '+txt(p.display_name,p.uid)+' in the Physical WAN tile'});
            checkbox.checked=self.hiddenUids.indexOf(p.uid)===-1;
            checkbox.addEventListener('change',function(){
                self._setWanVisible(p.uid,checkbox.checked);
            });
            menu.appendChild(h('label',{class:'ov-wan-picker-item'},[
                checkbox,h('span',{text:txt(p.display_name,p.uid)})]));
        });
        if (!all.length) {
            menu.appendChild(h('p',{class:'ov-muted',text:'No physical WANs reported.'}));
        }
        details.appendChild(summary);details.appendChild(menu);tile.appendChild(details);
        // The native summary is the sole trigger for this control.
        // KPI body clicks must not change settings or open the menu.
        return tile;
    };
    Overview.prototype._render = function () {
        var snap = this.snapshot, topo = this.topology,
            phys = validArray(topo.physical);
        var overlays = validArray(topo.overlays), bonds = validArray(topo.bonds);
        var rules = validArray((snap.traffic_steering || {}).logical_rules);
        document.querySelectorAll('.ov-popover.ov-portal').forEach(function (p) { p.remove(); });
        U.clear(this.context); U.clear(this.stats); U.clear(this.topSection);
        U.clear(this.main); U.clear(this.bottom);
        child(this.context, [h('strong', {class: 'ov-context ov-router-name',
            text: txt((snap.system_summary || {}).router_name, 'Router name unavailable')})]);
        child(this.stats, [
            this._physicalTile(false),
            stat('SD-WAN overlays', overlays.length, '', 'layer-group'),
            stat('WBOND interfaces', bonds.length, '', 'link'),
            stat('Logical steering rules', rules.length, 'Latest collected snapshot', 'project-diagram'),
            stat('Last observed', clock12(snap.timestamp, true), countText(this.dayMeta), 'clock')
        ]);
        // Independent rows: network relationships size themselves to the
        // number of runtime members, not the height of unrelated widgets.
        child(this.topSection, [this._topology(topo, phys, bonds)]);
        child(this.main, [
            h('div',{class:'ov-analysis-stack'},[
                this._steering(rules,validArray(snap.traffic_classes)),
                this._throughputPanel()
            ]),
            h('div',{class:'ov-analysis-stack'},[
                this._bond(bonds),this._events()
            ])
        ]);
    };
    Overview.prototype._renderEvents = function () {
        if (!this.eventsHost) { return; }
        U.clear(this.eventsHost);
        this.eventsHost.appendChild(this._eventsTable());
    };
    Overview.prototype._topology = function (topo, phys, bonds) {
        var self = this;
        if (this._topologyObserver) { this._topologyObserver.disconnect(); this._topologyObserver = null; }
        var container = h('div'), flow = h('div', {class: 'ov-topology' + (bonds.length ? '' : ' ov-topology-no-bond')});
        var model = ((this.snapshot || {}).wan || {}).identity || {};
        var router = h('div', {class: 'ov-node ov-router'}, [
            h('span', {class: 'ov-topology-glyph', 'aria-hidden':'true'}, [h('i', {class:'fas fa-server'})]),
            h('div', {}, [h('strong', {text:'NCOS Router'}),
                h('span', {class:'ov-muted', text:txt(model.host_model, 'Router model unavailable')})])]);
        flow.appendChild(router);
        var first = bonds[0], bondNode = null;
        var configured = validArray((this.wbondConfig || {}).configured);
        var matchedConfig = configured.filter(function(c) {
            return first && (c.association || {}).state === 'candidate' &&
                (c.association || {}).runtime_bond_iface === first.iface;
        });
        var policy = matchedConfig.length === 1 ? matchedConfig[0] : null;
        var configuredName = policy && policy.name;
        if (first) {
            var health = bondHealth(first);
            if (policy && health.kind !== 'down') {
                var configuredUids = {}, runtimeUids = {};
                validArray(policy.criteria).forEach(function(c) {
                    validArray(c.expected_members).forEach(function(e) {
                        if(e.physical_uid)configuredUids[e.physical_uid]=true;
                    });
                });
                validArray(first.members).forEach(function(m) {
                    if((m.physical || {}).uid)runtimeUids[m.physical.uid]=true;
                });
                var missing = Object.keys(configuredUids).filter(function(uid) {
                    return !runtimeUids[uid];
                });
                if(missing.length || missingCriteria(policy).some(function(c){return c.expected_resolution==='no_matching_wan';}))health = {kind:'degraded',text:'Degraded',
                    reason:'Configured WAN selection is not satisfied'};
            }
            bondNode = h('div', {class: 'ov-node ov-bond ov-bond-' + health.kind}, [
                h('span', {class:'ov-topology-glyph', 'aria-hidden':'true'}, [h('i', {class:'fas fa-link'})]),
                h('div', {}, [
                    h('strong', {text:configuredName?'Bonded WAN – '+configuredName:txt(first.display_name,'Bonded WAN')}),
                    h('span', {class:'ov-health ov-health-' + health.kind, text:health.text})])]);
            // Keep the topology Bond tooltip deliberately minimal.
            // Health/status colors remain on the Bonded WAN node itself.
            var runtime = validArray((this.wbond || {}).bonds).filter(function (v) {
                return v.iface === first.iface;
            })[0] || {};
            var obs = runtime.observed || first.observed || {};
            var rows = [['Bond interface', first.iface],
                ['Link state', obs.link_state],
                ['Bonding mode', obs.bonding_mode],
                ['Operation mode', policy ? (policy.operating_mode==='static'?'Static':policy.operating_mode==='dynamic'?'Dynamic':'Unknown') : 'Unverified']];
            var wrap = h('span',{class:'ov-popover-wrap'});
            var b = h('button',{class:'ov-iconbtn',type:'button',text:'i',
                'aria-label':'Bonded WAN details'});
            var pop = makePopover('Bonded WAN details',rows);
            if(policy){
                pop.appendChild(h('strong',{class:'ov-config-weight-heading',text:'Configured Weights'}));
                validArray(policy.criteria).forEach(function(c){
                    pop.appendChild(h('div',{class:'ov-popover-row'},[
                        h('span',{text:criterionLabel(c)}),
                        h('code',{text:number(c.weight)===null?'—':String(c.weight)})]));
                });
            }
            wrap.appendChild(b);wrap.appendChild(pop);bondNode.appendChild(wrap);
            attachPopover(b,pop);
            flow.appendChild(bondNode);
        }
        var members = h('div', {class:'ov-member-list'});
        // Active runtime members remain in topology regardless of KPI tile
        // visibility preferences. Keep degraded/down attachments visible too.
        var visible = first ? validArray(first.members).slice() : phys.slice();
        // Configured membership and current runtime attachment are separate.
        if (first && policy) {
            var runtimeUids = {};
            visible.forEach(function(m) {
                var uid=(m.physical || {}).uid;
                if (uid)runtimeUids[uid]=true;
            });
            validArray(policy.criteria).forEach(function(c) {
                validArray(c.expected_members).forEach(function(e) {
                    if (!e.physical_uid || runtimeUids[e.physical_uid])return;
                    runtimeUids[e.physical_uid]=true;
                    visible.push({_expected:true,physical:{state:'resolved',uid:e.physical_uid},
                        observed:{link_attach_state:'unavailable'},
                        expected_state:e.connection_state,
                        expected_disabled:e.administratively_disabled});
                });
            });
        }
        if(first && policy){
            missingCriteria(policy).forEach(function(c){
                visible.push({_missing:true,criterion:c,physical:{},observed:{}});
            });
        }
        function memberOrder(m) {
            var ref = first ? (m.physical || {}) : {uid:m.uid};
            var path = validArray(topo.physical).filter(function (p) {return p.uid === ref.uid;})[0];
            var owner = String(((path || {}).identity || {}).modem_owner || '');
            if (owner === 'internal') {return 0;}
            if (owner === 'captive') {return 2;}
            return 1;
        }
        visible = visible.slice().sort(function (a,b) {return memberOrder(a)-memberOrder(b);});
        if (!visible.length) { members.appendChild(h('p', {class:'ov-muted', text:'No displayable WAN members.'})); }
        visible.forEach(function (m) {
            var ref = first ? m.physical || {} : {state:'resolved',uid:m.uid};
            var path = phys.filter(function (p) { return p.uid === ref.uid; })[0] ||
                validArray(topo.hidden_physical).filter(function (p) { return p.uid === ref.uid; })[0];
            var name = m._missing ? criterionLabel(m.criterion) : path ? txt(path.display_name, path.uid) : 'Unresolved physical WAN';
            var observed = first ? m.observed || {} : path && path.observed || {};
            var attached = String(observed.link_attach_state || '').toLowerCase() === 'attached';
            var good = first ? attached : maybeStatus(observed) === 'connected';
            var state = m._missing ? (m.criterion.expected_resolution==='no_matching_wan'?'No matching WAN connection':'Matching WAN unverified') : m._expected ? 'Not attached to WBOND' :
                first ? txt(observed.link_attach_state,'Unknown') : pathState(path || m);
            var overlay = m.overlay && m.overlay.state === 'resolved' ?
                validArray(topo.overlays).filter(function (o) {return o.uid === m.overlay.uid;})[0] : null;
            // GRE bond member tunnel and sdwan-* overlay are different NCOS layers.
            // Prefer the overlay's reported UID when available; never synthesize a name.
            var sdwanTunnel = overlay ? (overlay.uid || overlay.iface) : null;
            if (sdwanTunnel === m.tunnel_iface) { sdwanTunnel = null; }
            var rows = m._missing ? [['Connection state',state]] : first ?
                [['Bond tunnel',m.tunnel_iface],['SD-WAN tunnel',sdwanTunnel],
                 ['Physical interface',m.reported_intf_name || (path && path.uid)]] :
                [['Physical interface',m.uid]];
            if(m._expected)rows.unshift(['Bond membership',state]);
            var wrap = h('span', {class:'ov-popover-wrap'});
            var btn = h('button', {type:'button',class:'ov-iconbtn', text:'i','aria-label':'Details for '+name});
            var pop = makePopover(name, rows);
            wrap.appendChild(btn); wrap.appendChild(pop); attachPopover(btn,pop);
            members.appendChild(h('div', {class:'ov-node ov-member'+(m._missing || m._expected?' ov-member-missing':'')}, [
                h('span', {class:'ov-topology-glyph', 'aria-hidden':'true'},
                    [h('i', {class:'fas fa-'+ (path && path.kind === 'ethernet' ? 'ethernet' : 'signal')})]),
                h('div', {class:'ov-member-info'}, [
                    h('span', {class:'ov-member-name', text:name}),
                    h('span', {class:'ov-health ov-health-'+(good?'active':m._missing || m._expected?'unknown':'down'), text:state})]),
                wrap]));
        });
        flow.appendChild(members);
        if(first){
            var represented={};
            visible.forEach(function(m){var uid=(m.physical||{}).uid;if(uid)represented[uid]=true;});
            var outside=phys.filter(function(p){return !represented[p.uid] && maybeStatus(p.observed)==='connected';});
            if(outside.length){
                flow.classList.add('ov-has-outside');
                outside.forEach(function(p){
                    var name=p.display_name||p.uid;
                    var wrap=h('span',{class:'ov-popover-wrap'});
                    var btn=h('button',{class:'ov-iconbtn',type:'button',text:'i','aria-label':'Details for '+name});
                    var associated=validArray(topo.overlays).filter(function(o){
                        return (o.underlay||{}).state==='resolved' && o.underlay.uid===p.uid;
                    });
                    var tunnelIds=associated.map(function(o){return o.uid||o.iface;}).filter(Boolean);
                    var pop=makePopover(name,[['Connection state','Connected'],
                        ['Bond membership',policy?'Outside configured bond':'Not observed in bond'],
                        ['SD-WAN tunnel',tunnelIds.length?tunnelIds.join(', '):'Not reported'],
                        ['Physical interface',p.uid]]);
                    wrap.appendChild(btn);wrap.appendChild(pop);attachPopover(btn,pop,true);
                    members.appendChild(h('div',{class:'ov-node ov-member ov-member-outside'},[
                        h('span',{class:'ov-topology-glyph','aria-hidden':'true'},[
                            h('i',{class:'fas fa-'+(p.kind==='ethernet'?'ethernet':'signal')})]),
                        h('div',{class:'ov-member-info'},[
                            h('span',{class:'ov-member-name',text:name}),
                            h('span',{class:'ov-health ov-health-active',text:'Connected'})]),wrap]));
                });
            }
        }
        container.appendChild(flow);
        container.appendChild(this._paths(phys, validArray(topo.overlays),
            (this.snapshot || {}).swans, first));
        // Draw continuous, rounded paths from actual card positions, not CSS arrows.
        this._connectTopology(flow, router, bondNode, members);
        if (validArray(topo.unresolved).length) {
            container.appendChild(h('p', {class:'ov-muted', text:validArray(topo.unresolved).length+
                ' unresolved topology association(s).'}));
        }
        return panel('Topology & Relationship',container);
    };
    Overview.prototype._connectTopology = function (flow, router, bond, memberList) {
        var self = this;
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns,'svg');
        svg.setAttribute('class','ov-connector-canvas');
        svg.setAttribute('aria-hidden','true');
        flow.insertBefore(svg,flow.firstChild);
        function paint() {
            if (!flow.isConnected) {return;}
            var bb = flow.getBoundingClientRect(), w = flow.clientWidth, ht = flow.clientHeight;
            if (!w || !ht) {return;}
            svg.setAttribute('viewBox','0 0 '+w+' '+ht);
            svg.setAttribute('width',w);svg.setAttribute('height',ht);
            while (svg.firstChild) {svg.removeChild(svg.firstChild);}
            function coords(el, edge) {
                var r = el.getBoundingClientRect();
                return {x: (edge === 'left' ? r.left : edge === 'right' ? r.right : r.left+r.width/2)-bb.left,
                        y:(edge === 'top' ? r.top : edge === 'bottom' ? r.bottom : r.top+r.height/2)-bb.top};
            }
            var small = getComputedStyle(flow).flexDirection==='column' && getComputedStyle(flow).display==='flex';
            function path(a,b,kind) {
                var d;
                if (small) {
                    var ydelta = Math.max(10,(b.y-a.y)*.48);
                    d='M'+a.x+','+a.y+' C'+a.x+','+(a.y+ydelta)+' '+b.x+','+(b.y-ydelta)+' '+b.x+','+b.y;
                } else {
                    var dx=Math.max(14,(b.x-a.x)*.5);
                    d='M'+a.x+','+a.y+' C'+(a.x+dx)+','+a.y+' '+(b.x-dx)+','+b.y+' '+b.x+','+b.y;
                }
                if(kind){
                    var line=document.createElementNS(ns,'path');line.setAttribute('d',d);
                    line.setAttribute('class','ov-connector-'+kind);line.setAttribute('stroke-width','2');svg.appendChild(line);return;
                }
                [['ov-connector-glow',8],['ov-connector-soft',4],['ov-connector-core',2]].forEach(function (spec) {
                    var el=document.createElementNS(ns,'path');
                    el.setAttribute('d',d);el.setAttribute('class',spec[0]);
                    el.setAttribute('stroke-width',spec[1]);svg.appendChild(el);
                });
            }
            var origin=router;
            if (bond) {
                path(coords(router,small?'bottom':'right'),coords(bond,small?'top':'left'));
                origin=bond;
            }
            Array.prototype.forEach.call(memberList.querySelectorAll('.ov-member'),function (card) {
                if(card.classList.contains('ov-member-outside') && bond){
                    var a=coords(router,small?'bottom':'right'), b=coords(card,small?'top':'left');
                    // Route around the bond node, not through it.
                    var edge=coords(bond,small?'right':'bottom');
                    // Rounded bypass with a shared glow/core treatment, routed
                    // through the clear gutter below (or beside) the bond.
                    var d;
                    if(small){
                        // Enter the independent card from its right edge so
                        // the bypass never crosses the other WAN cards.
                        b=coords(card,'right');
                        var side=w-4, startY=a.y+10;
                        d='M'+a.x+','+a.y+' C'+(a.x+(side-a.x)*.65)+','+a.y+' '+side+','+a.y+' '+side+','+startY+
                            ' C'+side+','+(startY+(b.y-startY)*.35)+' '+side+','+(b.y-12)+' '+side+','+(b.y-8)+
                            ' Q'+side+','+b.y+' '+b.x+','+b.y;
                    }else{
                        var br=bond.getBoundingClientRect();
                        var start=br.left-bb.left-5, end=br.right-bb.left+5;
                        var y=Math.max(edge.y+10,b.y);
                        // Continuous cubic swoops in the side gutters with
                        // horizontal tangents under the bond and at the card.
                        var dx1=Math.max(1,start-a.x), dx2=Math.max(1,b.x-end);
                        d='M'+a.x+','+a.y+
                            ' C'+(a.x+dx1*.55)+','+a.y+' '+(start-dx1*.55)+','+y+' '+start+','+y+
                            ' C'+(start+(end-start)/3)+','+y+' '+(end-(end-start)/3)+','+y+' '+end+','+y+
                            ' C'+(end+dx2*.55)+','+y+' '+(b.x-dx2*.55)+','+b.y+' '+b.x+','+b.y;
                    }
                    [['glow',8],['soft',4],['core',2]].forEach(function(spec){
                        var bypass=document.createElementNS(ns,'path');bypass.setAttribute('d',d);
                        bypass.setAttribute('class','ov-connector-outside ov-connector-'+spec[0]);
                        bypass.setAttribute('stroke-width',spec[1]);svg.appendChild(bypass);
                    });
                }else{
                    path(coords(origin,small?'bottom':'right'),coords(card,small?'top':'left'),
                        card.classList.contains('ov-member-missing')?'missing':null);
                }
            });
        }
        window.requestAnimationFrame(paint);
        if (typeof ResizeObserver !== 'undefined') {
            this._topologyObserver = new ResizeObserver(function () {window.requestAnimationFrame(paint);});
            this._topologyObserver.observe(flow);
        }
    };
    function ruleDetails(rule, trafficClasses, value, p, n) {
        var branch = validArray(rule.branches)[0] || {};
        var tcId = branch.traffic_class_id || rule.traffic_class_id;
        var tcName = branch.traffic_class_name || rule.traffic_class_name;
        var tc = trafficClasses.filter(function (t) {
            return (tcId && (t.intent_id === tcId || t.traffic_class_id === tcId)) ||
                (!tcId && tcName && t.name === tcName);
        })[0] || null;
        var rawSelector = rule.wan_selector_type || branch.wan_selector_type;
        var selectorLabels = {explicit_priority:'Custom',bonded:'Bonded WAN',
            all_sdwan:'All SD-WAN',specific:'Specific WAN',unknown:'Unavailable'};
        var selector = selectorLabels[rawSelector] || rawSelector;
        var priorities = validArray(branch.wan_priority_order).length ?
            branch.wan_priority_order : validArray(rule.wan_priority_order);
        var rows = [['WAN Selector', selector],
            ['Allow Failover', typeof branch.failover === 'boolean' ? (branch.failover ? 'Enabled' : 'Disabled') :
                (typeof rule.failover === 'boolean' ? (rule.failover ? 'Enabled' : 'Disabled') : 'Unavailable')],
            ['Traffic Class', tc ? tc.name : (tcName || 'Unavailable')]];
        if (rawSelector === 'explicit_priority' || (rule.wan_priority_enabled && priorities.length)) {
            rows.push(['Priority List', rule.wan_priority_enabled ? 'Enabled' : 'Disabled']);
            priorities.forEach(function (v, i) {
                var triggerString = typeof v === 'string' ? v : (v && v.trigger_string);
                var name = v && (v.display_name || v.name);
                var expression = String(triggerString || '');
                // NCOS selector terms are %-delimited. Extract only provider/service
                // fields that the actual compiled expression explicitly contains.
                var carrier = expression.match(/(?:^|%)carrid\|roughly contains\|([^%]+)/i);
                var service = expression.match(/(?:^|%)service_type\|is\|([^%]+)/i);
                var subtype = expression.match(/(?:^|%)subtype\|is\|([^%]+)/i);
                var kind = expression.match(/(?:^|%)type\|is\|([^%]+)/i);
                if (!name && carrier) {
                    var provider = carrier[1].trim();
                    if (/^att$/i.test(provider)) { provider = 'AT&T'; }
                    name = provider + (service ? ' ' + service[1].toUpperCase() : '');
                }
                if (!name && kind && /^wbond$/i.test(kind[1])) { name = 'Bonded WAN'; }
                if (!name && subtype && /^ethernet$/i.test(subtype[1])) { name = 'Ethernet'; }
                if (!name && subtype && /^wwan$/i.test(subtype[1])) { name = 'Wireless WAN'; }
                if (!name && service) { name = service[1].toUpperCase() + ' SD-WAN (any provider)'; }
                if (!name && subtype && /^mdm$/i.test(subtype[1])) { name = 'Cellular SD-WAN'; }
                if (!name && kind && /^sdwan$/i.test(kind[1])) { name = 'SD-WAN (any interface)'; }
                var ncmOrder = v && typeof v.trigger_priority === 'number' ? v.trigger_priority : null;
                rows.push(['WAN ' + (i + 1) + (ncmOrder === null ? '' : ' · Priority ' + ncmOrder),
                    name || 'Selector unavailable']);
            });
        }
        if (tc) {
            rows.push(['FEC', typeof tc.forward_error_correction === 'boolean' ?
                (tc.forward_error_correction ? 'Enabled' : 'Disabled') : 'Unavailable']);
            rows.push(['Multiple WAN', tc.loadbalance_algo ?
                (tc.loadbalance_algo === 'none' ? 'Disabled' : 'Enabled (' + tc.loadbalance_algo + ')') : 'Unavailable']);
            var modes = {flow_balance:'Multi-flow Optimization',flow_duplication:'Flow Duplication',
                flow_duplicate:'Flow Duplication',large_flow:'Large Flow Optimization',
                large_flow_optimization:'Large Flow Optimization'};
            rows.push(['Bonded WAN mode', modes[tc.wan_bonding_algorithm] || tc.wan_bonding_algorithm || 'Unavailable']);
        } else {
            rows.push(['FEC', 'Unavailable'], ['Multiple WAN', 'Unavailable'],
                ['Bonded WAN mode', 'Unavailable']);
        }
        rows.push(['Preferred flows', p], ['Nonpreferred flows', n]);
        var popup = makePopover(rule.logical_name || 'Steering rule', rows);
        popup.classList.add('ov-rule-popover');
        return popup;
    }
    Overview.prototype._steering = function (rules, trafficClasses) {
        var rows = [], body = h('div');
        rules.forEach(function (r) {
            var p = number(r.preferred_flows), n = number(r.nonpreferred_flows);
            if (p === null && n === null) { return; }
            rows.push({rule:r, name:txt(r.logical_name,'Unnamed rule'), value:(p || 0)+(n || 0), p:p, n:n});
        });
        rows.sort(function (a,b) { return b.value-a.value; });
        var max = rows.length ? rows[0].value : 0;
        rows.slice(0,5).forEach(function (r) {
            var meter = h('div', {class:'ov-flow-meter'}, [h('span', {style:'width:' +
                (max ? Math.round(r.value/max*100) : 0) + '%;'})]);
            var pop = ruleDetails(r.rule,trafficClasses,r.value,r.p,r.n);
            var trigger = h('button', {class:'ov-iconbtn ov-rule-info',type:'button',
                text:'i', 'aria-label':'Show configuration for steering rule '+r.name,
                title:'Steering rule details'});
            var wrap = h('span', {class:'ov-popover-wrap'}, [trigger,pop]);
            attachPopover(trigger,pop);
            body.appendChild(h('div',{class:'ov-flow'},[
                h('span',{class:'ov-rule-name',text:r.name}),meter,
                h('span',{class:'ov-flow-end'},[
                    h('span',{text:r.value.toLocaleString()+' flows'}),wrap])
            ]));
        });
        if (!rows.length) { body.appendChild(h('p',{class:'ov-muted',
            text:'No valid per-rule flow populations reported.'})); }
        body.appendChild(h('p',{class:'ov-muted',
            text:'Current/aging NCOS flow populations, not bandwidth or 24-hour totals.'}));
        return panel('Most Active Steering Rules',body);
    };
    // Stable carrier palette for WBOND members. Match explicit carrier names and
    // verified abbreviations; never assign a color from member position.
    function wbondCarrierColor(member) {
        var label = String((member || {}).physical_display_name || '');
        if (/(?:^|[^a-z0-9])(?:at&t|att)(?=$|[^a-z0-9])/i.test(label)) { return '#1677e8'; }
        if (/(?:^|[^a-z0-9])(?:t-mobile|tmobile|tmo)(?=$|[^a-z0-9])/i.test(label)) { return '#e0008b'; }
        if (/(?:^|[^a-z0-9])(?:verizon|vzw)(?=$|[^a-z0-9])/i.test(label)) { return '#d92332'; }
        // Ethernet, Starlink/SpaceX, and any unrecognized carrier use black.
        return '#181818';
    }
    // Configured criterion weights, runtime baseline and current direction weights
    // are separate quantities. Never infer traffic shares from any of these.
    Overview.prototype._bond = function (bonds) {
        var view = this.wbond || {}, cfgView = this.wbondConfig || {};
        var b = validArray(view.bonds)[0] || bonds[0] || {};
        var ob = b.observed || {}, members = validArray(b.members);
        var configList = validArray(cfgView.configured);
        var matchedConfig = configList.filter(function (c) {
            var assoc = c.association || {};
            return assoc.state === 'candidate' && assoc.runtime_bond_iface === b.iface;
        });
        var config = matchedConfig.length === 1 ? matchedConfig[0] : null;
        var content = h('div', {class:'ov-weight-dashboard'});
        var displayMembers = members.slice(), activeUids = {};
        members.forEach(function(m) {
            var uid=(m.physical || {}).uid;
            if(uid)activeUids[uid]=true;
        });
        var allPhys=validArray((this.topology || {}).physical).concat(
            validArray((this.topology || {}).hidden_physical));
        if(config)validArray(config.criteria).forEach(function(c) {
            validArray(c.expected_members).forEach(function(e) {
                if(!e.physical_uid || activeUids[e.physical_uid])return;
                activeUids[e.physical_uid]=true;
                var path=allPhys.filter(function(p){return p.uid===e.physical_uid;})[0];
                displayMembers.push({_expected:true,physical:{uid:e.physical_uid},
                    physical_display_name:path && path.display_name || e.physical_uid,
                    observed:{}});
            });
        });
        if(config){
            missingCriteria(config).forEach(function(c){
                displayMembers.push({_missing:true,physical_display_name:criterionLabel(c),
                    missing_state:c.expected_resolution==='no_matching_wan'?'No matching WAN':'Match unverified',observed:{}});
            });
        }
        if (!displayMembers.length) {
            content.appendChild(h('p',{class:'ov-muted',text:'No configured or runtime WBOND members reported.'}));
            return panel('WBOND Snapshot',content);
        }
        var mode = config ? config.operating_mode : null;
        var header = h('div',{class:'ov-weight-header'},[
            h('span',{class:'ov-weight-subhead',text:(config && config.name || 'WAN Bond')+' • '+members.length+' runtime member'+(members.length===1?'':'s')+(displayMembers.length>members.length?' · '+(displayMembers.length-members.length)+' expected, not attached':'')}),
            h('span',{class:'ov-weight-mode',text:mode === 'dynamic' ? 'Dynamic weights' :
                mode === 'static' ? 'Static weights' : 'Mode unverified'})
        ]);
        content.appendChild(header);
        function fmt(v) { return number(v) === null ? '—' : String(v); }
        function bar(value, color, max) {
            var n = number(value);
            var track = h('div',{class:'ov-weight-track'});
            if (n !== null && max > 0) {
                track.appendChild(h('span',{class:'ov-weight-fill',style:
                    'width:'+Math.max(0,Math.min(100,n/max*100))+'%;background:'+color}));
            }
            return track;
        }
        // Each direction is scaled against that direction's largest observed value,
        // so bars are relative visual comparisons, not percentage traffic shares.
        var dlMax = Math.max(0,...members.map(function (m) {
            return number((m.observed || {}).current_download_weight) || 0;
        }));
        var ulMax = Math.max(0,...members.map(function (m) {
            return number((m.observed || {}).current_upload_weight) || 0;
        }));
        var baselineMax = Math.max(0,...members.map(function (m) {
            return number((m.observed || {}).runtime_config_weight) || 0;
        }));
        var baselineTitle=h('span',{class:'ov-weight-baseline-head'},[
            h('span',{text:'Baseline'})
        ]);
        // A configuration criterion can match multiple runtime bond members.
        // Explain the provenance on demand; never imply the criterion value
        // is necessarily equal to any member's runtime config_weight.
        var explanation=[['Baseline source','Runtime members_list[].config_weight'],
            ['Configured policy source','config/sdwan_adv/wan_bonding members[].weight'],
            ['Relationship','NCOS assigns runtime baselines using its configured bonding policy; the general allocation formula has not been verified.']];
        if(config){
            validArray(config.criteria).forEach(function(c){
                var label=criterionLabel(c);
                explanation.push(['Policy criterion: '+txt(label,'Unknown'),fmt(c.weight)]);
            });
        }else{
            explanation.push(['Configured criteria','Unavailable or association not verified']);
        }
        var info=h('span',{class:'ov-popover-wrap'});
        var trigger=h('button',{class:'ov-iconbtn ov-weight-info',type:'button',text:'i',
            'aria-label':'Explain baseline and configured policy weights'});
        var pop=makePopover('How WBOND baseline works',explanation,
            'Runtime weights are router-reported control values, not measured traffic percentages.');
        info.appendChild(trigger);info.appendChild(pop);
        baselineTitle.appendChild(info);
        attachPopover(trigger,pop);
        var labelRow = h('div',{class:'ov-weight-column-head'},[
            h('span',{text:'Member'}),
            baselineTitle,
            h('span',{text:'Live download'}),
            h('span',{text:'Live upload'})
        ]);
        content.appendChild(labelRow);
        displayMembers.forEach(function (m,i) {
            var o=m.observed||{}, color=wbondCarrierColor(m);
            var label=txt(m.physical_display_name,txt(m.tunnel_iface,'Unknown member'));
            var vals=[o.runtime_config_weight,o.current_download_weight,o.current_upload_weight];
            var maxes=[baselineMax,dlMax,ulMax];
            var member=h('div',{class:'ov-weight-member'},[
                h('div',{class:'ov-weight-member-name'},[
                    h('span',{class:'ov-weight-dot',style:'background:'+color}),
                    h('span',{text:label+(m._missing?' · '+m.missing_state:m._expected?' · Not attached':'')})])
            ]);
            vals.forEach(function (v,j) {
                member.appendChild(h('div',{class:'ov-weight-metric'},[
                    h('strong',{text:fmt(v)}),bar(v,color,maxes[j])]));
            });
            content.appendChild(member);
        });
        content.appendChild(h('p',{class:'ov-weight-foot',text:
            'Router-reported control weights, not traffic percentages. Unattached configured WANs display unavailable runtime weights, not zero.'}));
        if (view.data_state === 'stale') {
            content.appendChild(h('p',{class:'ov-muted',text:'Runtime data stale — last successful observation shown.'}));
        }
        return panel('WBOND Snapshot',content);
    };
    Overview.prototype._paths = function (phys, overlays, swans, bond) {
        var swanById = {};
        validArray(swans && swans.paths).forEach(function (p) { swanById[p.uid] = p; });
        var table = h('table',{class:'ov-table ov-path-table'}), head=h('tr');
        ['Path','State','SWANS latency','SWANS jitter','Measurement'].forEach(function (t) {
            head.appendChild(h('th',{text:t}));
        });
        table.appendChild(h('thead',{},[head]));
        var body=h('tbody'), allowed={};
        phys.forEach(function (p) {allowed[p.uid]=true;});
        var count=0;
        phys.forEach(function (p) {
            if (!allowed[p.uid]) {return;}
            var assoc=overlays.filter(function (o) {
                return (o.underlay || {}).state==='resolved' &&
                    (o.underlay || {}).uid===p.uid;
            });
            var measurements=assoc.map(function (o) {return swanById[o.uid];}).filter(Boolean);
            // Only unambiguous, timestamped, measured SWANS paths qualify.
            // A disconnected Ethernet interface must not appear just because
            // its historical byte counter continues incrementing.
            var q=maybeStatus(p.observed)==='connected' && measurements.length===1 ? measurements[0] : null;
            if(!q || number(q.epoch)===null || (number(q.latency_ms)===null && number(q.jitter_ms)===null))return;
            count+=1;
            body.appendChild(h('tr',{},[
                cell(p.display_name || p.uid),
                cell(pathState(p),'ov-wrap ov-health-'+(maybeStatus(p.observed)==='connected'?'active':maybeStatus(p.observed)==='disconnected'?'down':'unknown')),
                cell(number(q.latency_ms)!==null?q.latency_ms+' ms':'—'),
                cell(number(q.jitter_ms)!==null?q.jitter_ms+' ms':'—'),
                cell(number(q.epoch)!==null?time(q.epoch):'—')
            ]));
        });
        if (!count) {
            body.appendChild(h('tr',{},[h('td',{colspan:'5',
                text:'No connected topology members with active SWANS measurements.'})]));
        }
        table.appendChild(body);
        return h('div',{class:'ov-topology-status'},[
            h('h3',{class:'ov-subheading',text:'WAN / Path Status'}),
            h('div',{class:'ov-table-wrap'},[table]),
            h('p',{class:'ov-muted',text:
                'Measurements shown only for connected WANs with uniquely associated SWANS data.'})
        ]);
    };
    Overview.prototype._events = function () {
        var self=this;
        this.eventsHost=h('div',{class:'ov-journal-host','aria-live':'polite'});
        var options=h('select',{class:'form-select ov-journal-window',
            'aria-label':'Recent journal history window'});
        [{v:'1',label:'1h'},{v:'6',label:'6h'},{v:'24',label:'24h'}].forEach(function(opt){
            options.appendChild(h('option',{value:opt.v,text:opt.label}));
        });
        options.value=String(this.journalHours);
        options.addEventListener('change',function(){
            self.journalHours=Number(options.value);
            self._loadJournal();
        });
        var controls=h('div',{class:'ov-journal-controls'},[
            h('label',{text:'History window'}),options]);
        this._renderEvents();
        return panel('Recent Changes & Events',this.eventsHost,controls);
    };
    Overview.prototype._loadJournal = function () {
        var self=this, token=++this.journalToken;
        this.journal=null;this.journalError=null;this._renderEvents();
        A.getJson('api/analytics/journal?hours='+this.journalHours+'&limit=30')
            .then(function(response){
                if(token!==self.journalToken)return;
                self.journal=response.data;self._renderEvents();
                // Journal is already persisted data: annotate the chart
                // without collecting from NCOS or refetching rate history.
                if(self.series && self.series.length && self.chartFrom && self.chartTo) {
                    self._drawChart(self.chartFrom,self.chartTo);
                }
            }).catch(function(err){
                if(token!==self.journalToken)return;
                self.journalError=A.describe(err);self._renderEvents();
            });
    };
    Overview.prototype._eventsTable = function () {
        var j=this.journal;
        if (!j) {
            return h('p',{class:'ov-muted',text:this.journalError?
                'Historical journal unavailable: '+this.journalError:
                'Loading recorded changes and events…'});
        }
        var entries=validArray(j.entries).filter(function(e){
            return number(e.timestamp)!==null;
        });
        var table=h('table',{class:'ov-table ov-journal-table'}),
            header=h('tr');
        ['Time','Source','Subject','Observed change'].forEach(function(v){
            header.appendChild(h('th',{text:v}));
        });
        table.appendChild(h('thead',{},[header]));
        var body=h('tbody');
        function readable(val) {
            if (val===null||val===undefined||val==='')return null;
            if(typeof val==='object') {
                try {return JSON.stringify(val).slice(0,280);}catch(_){return '[structured detail]';}
            }
            return String(val).slice(0,280);
        }
        // Resolve current WAN names for legibility, but keep historical UIDs
        // as fallback: an identity observed in the past might no longer exist.
        var names={}, topology=this.topology||{};
        validArray(topology.physical).concat(validArray(topology.overlays))
            .forEach(function(p){
                if(p.uid && p.display_name){names[p.uid]=p.display_name;}
            });
        validArray(topology.bonds).forEach(function(bond){
            if(bond.iface){names[bond.iface]=bond.display_name||'Bonded WAN';}
            validArray(bond.members).forEach(function(m){
                var id=(m.physical||{}).uid||m.member_uid;
                if(id && m.physical_display_name && !names[id]){
                    names[id]=m.physical_display_name;
                }
            });
        });
        validArray((this.wbondConfig || {}).configured).forEach(function(c) {
            var assoc=c.association||{};
            if(assoc.state==='candidate' && assoc.runtime_bond_iface && c.name) {
                names[assoc.runtime_bond_iface]=c.name;
            }
        });
        validArray((this.wbond || {}).bonds).forEach(function(b) {
            validArray(b.members).forEach(function(m) {
                if(m.tunnel_iface && m.physical_display_name) {
                    names[m.tunnel_iface]=m.physical_display_name;
                }
            });
        });
        entries.forEach(function(e){
            var details=e.details||{},weightChange=e.kind==='bond_weight_adjustment';
            var changes=weightChange?validArray(details.changed_members):[];
            var subject=names[e.subject] || e.subject;
            var summary=weightChange && changes.length ?
                'WBOND '+(changes.every(function(c){return c.direction==='upload';})?'upload':
                    changes.every(function(c){return c.direction==='download';})?'download':
                    'member')+' weights changed ('+
                    changes.filter(function(c,i,all){
                        return all.findIndex(function(v){return v.member_uid===c.member_uid;})===i;
                    }).length+' members)' : e.summary;
            var row=h('tr',{},[
                cell(clock12(e.timestamp,true)),cell(e.source),
                cell(subject),cell(summary,'ov-wrap')
            ]);
            var rows,description,popTitle;
            if(weightChange && changes.length) {
                // The stored journal includes exact member UIDs, direction and
                // old/new weights. Resolve names only from current topology;
                // if unavailable, retain the UID rather than invent a carrier.
                rows=[
                    ['Observed from',number(details.previous_observed_ts)!==null?
                        time(details.previous_observed_ts):null],
                    ['Observed to',number(details.detected_ts)!==null?
                        time(details.detected_ts):null]
                ];
                changes.forEach(function(change){
                    var uid=change.member_uid;
                    var label=names[uid] || uid || 'Unresolved WAN member';
                    var prev=number(change.previous),next=number(change.current);
                    var diff=prev!==null && next!==null?next-prev:null;
                    var amount=diff===null?'':(' ('+(diff>0?'+':'')+diff+')');
                    var direction=change.direction==='download'?'Download':
                        change.direction==='upload'?'Upload':'Weight';
                    rows.push([label+' — '+direction,
                        (prev===null?'Unknown':prev)+' → '+
                        (next===null?'Unknown':next)+amount]);
                });
                description='These are NCOS member control weights, not traffic percentages. '+
                    'Changes were detected between the two observations shown.';
                popTitle='WBOND member weight changes';
            } else {
                rows=[
                    ['Source',e.source],['Time basis',e.time_semantics==='ncos_event_time'?
                        'NCOS event timestamp':'Detected between observations'],
                    ['Observed interval start',number(details.previous_observed_ts)!==null?
                        time(details.previous_observed_ts):null],
                    ['Detected at',number(details.detected_ts)!==null?
                        time(details.detected_ts):null],
                    ['NCOS reason',details.reason],['Previous',readable(details.previous)],
                    ['Current',readable(details.current)],['From WAN',details.from],
                    ['To WAN',details.to],['Flows moved',details.flows_moved],
                    ['Interface',details.uid||details.member_uid||details.bond_interface],
                    ['Definition field',details.field],['Definition version',
                        details.to_version],['Derived from',details.derived_from],
                    ['Across collection gap',details.across_gap===true?'Yes':null]
                ];
                description='NCOS event times are reported; observed changes are not exact event times.';
                popTitle='Recorded event details';
            }
            var wrap=h('span',{class:'ov-popover-wrap'});
            var button=h('button',{type:'button',class:'ov-iconbtn',text:'i',
                'aria-label':'Journal entry details'});
            var pop=makePopover(popTitle,rows,description);
            if(weightChange && changes.length){pop.classList.add('ov-journal-weights');}
            wrap.appendChild(button);wrap.appendChild(pop);
            row.lastChild.appendChild(document.createTextNode(' '));
            row.lastChild.appendChild(wrap);attachPopover(button,pop);
            body.appendChild(row);
        });
        if (!entries.length){
            body.appendChild(h('tr',{},[h('td',{colspan:'4',
                text:'No reported NCOS events or material observed changes in this history window.'})]));
        }
        table.appendChild(body);
        var windowInfo=j.window||{},partial=!!j.coverage_partial;
        var previous=j.last_ncos_event, context=null;
        if(previous && number(previous.timestamp)!==null){
            var details=previous.details||{};
            context=h('div',{class:'ov-journal-last-known'},[
                h('strong',{text:'Last NCOS event'}),
                h('table',{class:'ov-table ov-journal-table'},[
                    h('thead',{},[h('tr',{},['Time','Source','Subject','Observed change'].map(function(v){return h('th',{text:v});}))]),
                    h('tbody',{},[h('tr',{},[cell(clock12(previous.timestamp,true)),
                        cell(previous.source||'NCOS'),cell(names[previous.subject]||previous.subject),
                        cell(previous.summary,'ov-wrap')])])]),
                h('span',{class:'ov-muted',text:'Historical context only; not counted as a change within the selected window.'})
            ]);
        }
        var observed=number(j.recorded_observations);
        var note=(observed===null?'History observation count unavailable. ':
            'Scanned '+observed+' stored observations. ')+
            'Journal combines retained observations, steering definition versions and the latest NCOS event cache. '+
            'Reported events keep their original timestamps; state, weight and definition changes are detected between observations. '+
            'Weight adjustments are control values, not traffic percentages.';
        if(partial)note+=' History scan was partial; newer records may not be included.';
        if(j.events_truncated)note+=' Showing the most recent 30 journal entries.';
        return h('div',{class:'ov-journal'},[
            h('div',{class:'ov-journal-list ov-table-wrap'},[table]),
            context,
            h('p',{class:'ov-muted',text:note})]);
    };
    Overview.prototype._throughputPanel = function () {
        var self=this;
        this.chartHost=h('div',{class:'ov-chart-host','aria-live':'polite'});
        this.chartLegend=h('div',{class:'ov-legend'});
        this.chartZoomIn=h('button',{type:'button',class:'ov-zoom-btn',text:'+',title:'Zoom in on latest recorded intervals',
            'aria-label':'Zoom in on throughput history'});
        this.chartZoomOut=h('button',{type:'button',class:'ov-zoom-btn',text:'−',title:'Zoom out to a longer recorded interval',
            'aria-label':'Zoom out of throughput history'});
        this.chartZoomReset=h('button',{type:'button',class:'ov-zoom-reset',text:'Fit',title:'Fit available history',
            'aria-label':'Fit available recorded throughput history'});
        this.chartZoomIn.disabled=true;
        this.chartZoomOut.disabled=true;
        this.chartZoomReset.disabled=true;
        this.chartZoomIn.addEventListener('click',function(){
            self._zoomChart(0.5);
        });
        this.chartZoomOut.addEventListener('click',function(){
            self._zoomChart(2);
        });
        this.chartZoomReset.addEventListener('click',function(){
            self.chartZoom=1;self.chartView=null;
            self._drawChart(self.chartFrom,self.chartTo);
        });
        this.chartDirectionSelect=h('select',{
            class:'form-select ov-direction-select',id:'ov-chart-direction',
            'aria-label':'Throughput direction'
        },[
            h('option',{value:'rx',text:'Download'}),
            h('option',{value:'tx',text:'Upload'})
        ]);
        this.chartDirectionSelect.value=this.chartDirection;
        this.chartDirectionSelect.addEventListener('change',function(){
            self.chartDirection=self.chartDirectionSelect.value==='tx'?'tx':'rx';
            // Changing direction redraws the already-fetched intervals.
            // Preserve any manually selected time range and interface focus.
            self._drawChart(self.chartFrom,self.chartTo);
        });
        var controls=h('div',{class:'ov-history-controls'},[
            h('label',{for:'ov-chart-direction',text:'Traffic'}),this.chartDirectionSelect,
            h('label',{for:'ov-chart-time-range',text:'History window'}),this.chartRange,
            this.chartZoomOut,this.chartZoomIn,this.chartZoomReset
        ]);
        var content=h('div',{class:'ov-chart-content'},[
            h('div',{class:'ov-chart-layout'},[this.chartHost,this.chartLegend]),
            h('p',{class:'ov-chart-foot',text:
                'Historical interface rates from stored counters. Drag to select a time range; use +/− to zoom, Fit to reset, and the legend to focus an interface. Traffic layers are not additive.'})
        ]);
        return panel('Interface Throughput',content,controls);
    };
    Overview.prototype._chartInterfaces = function () {
        var topo=this.topology || {}, all=[],seen={};
        function add(uid,label,cls,color) {
            if (!uid || seen[uid] || all.length>=MAX_CHART_SERIES) {return;}
            seen[uid]=true;
            all.push({uid:uid,label:txt(label,uid),cls:cls,color:color});
        }
        function colorOf(p) {
            return wbondCarrierColor({physical_display_name:p.display_name||''});
        }
        var bonds=validArray(topo.bonds), bond=bonds[0]||null;
        var phys=validArray(topo.physical);
        if (bond) {
            var ref=bond.wbond_device || {};
            if (ref.state==='resolved' && ref.uid) {
                add(ref.uid,bond.display_name || 'Bonded WAN','wbond','#168567');
            }
        }
        phys.forEach(function(p){add(p.uid,p.display_name,'physical',colorOf(p));});
        return all;
    };
    Overview.prototype.loadChart = function () {
        var self = this, token = ++this.chartToken;
        if (!this.snapshot || !this.chartHost) { return; }
        var choices = this._chartInterfaces();
        U.clear(this.chartHost); U.clear(this.chartLegend);
        if (!choices.length) { this.chartHost.appendChild(h('p', {class: 'ov-loading', text: 'No interfaces available for throughput history.'})); return; }
        if (this.activeUid && !choices.some(function (i) {return i.uid===this.activeUid;},this)) {
            this.activeUid=null;
        }
        this.chartHost.appendChild(h('p', {class: 'ov-loading', text: 'Loading stored throughput history…'}));
        var now = number(this.snapshot.timestamp) || (Date.now() / 1000);
        var from = now - Number(this.range);
        this.chartFrom=from;this.chartTo=now;
        // Bounded per-interface reads. A failure on a single path does not erase the rest.
        Promise.all(choices.map(function (i) {
            return A.fetchRates(i.uid, from).then(function (r) {
                var parsed = S.buildIntervals(r.rates);
                return {uid:i.uid,label:i.label,color:i.color,cls:i.cls,intervals:parsed.intervals,
                    fetched:r.rates.length,unplaced:parsed.unplaced,
                    truncated:r.truncated,skippedLines:r.skippedLines};
            }).catch(function (err) { return {uid:i.uid,label:i.label,color:i.color,cls:i.cls,intervals:[],error:A.describe(err)}; });
        })).then(function (results) {
            if (token !== self.chartToken) { return; }
            self.series = results;
            try { self._drawChart(from, now); }
            catch (err) { U.clear(self.chartHost); self.chartHost.appendChild(h('p',
                {class:'ov-loading',text:'Unable to render throughput history: '+String(err && err.message || err)})); }
        }).catch(function (err) { if (token === self.chartToken) { U.clear(self.chartHost);
            self.chartHost.appendChild(h('p',{class:'ov-loading',text:'Throughput history unavailable: '+A.describe(err)})); } });
    };
    // Browser-only viewport adjustment. The available series stays in memory;
    // adjusting the visible axes never calls the analytics API or NCOS.
    Overview.prototype._zoomChart = function (factor) {
        var fit=this.chartFit;
        if (!fit || !this.series || !this.series.length) {return;}
        var current=this.chartView || {from:fit.from,to:fit.to},
            center=(current.from+current.to)/2,
            span=Math.min(fit.to-fit.from,Math.max(30,
                (current.to-current.from)*factor));
        var left=Math.max(fit.from,Math.min(fit.to-span,center-span/2));
        var right=left+span;
        this.chartView=(span>=fit.to-fit.from-0.001) ?
            null : {from:left,to:right};
        this.chartZoom=span>=fit.to-fit.from-0.001?1:
            (fit.to-fit.from)/span;
        this._drawChart(this.chartFrom,this.chartTo);
    };
    Overview.prototype._drawChart = function (from, to) {
        var self = this, series = this.series,
            direction = this.chartDirection === 'tx' ? 'tx' : 'rx';
        U.clear(this.chartHost); U.clear(this.chartLegend);
        // Keep the chosen history window for API reads, but zoom the plot when
        // only a short span of that window has observations (e.g. after install).
        // Never imply the missing part of a selected window contains samples.
        var measured = [];
        series.forEach(function (s) {
            s.intervals.forEach(function (iv) {
                if (number(iv.end) !== null && number(iv[direction]) !== null &&
                    iv.end >= from && iv.end <= to) { measured.push(iv); }
            });
        });
        var plotFrom = from, plotTo = to, zoomed = false, coverageStart = null, coverageEnd = null;
        if (measured.length) {
            var earliest = Math.min.apply(null, measured.map(function (iv) { return iv.start; }));
            var latest = Math.max.apply(null, measured.map(function (iv) { return iv.end; }));
            coverageStart = earliest; coverageEnd = latest;
            var recordedSpan = Math.max(1, latest - earliest), chosenSpan = to - from;
            if (recordedSpan < chosenSpan * 0.4) {
                var padding = Math.max(60, recordedSpan * 0.08);
                plotFrom = Math.max(from, earliest - padding);
                plotTo = Math.min(to, latest + padding);
                // A very short collection still needs a legible horizontal scale.
                if (plotTo - plotFrom < 300) {
                    var center = (plotFrom + plotTo) / 2;
                    plotFrom = Math.max(from, center - 150);
                    plotTo = Math.min(to, plotFrom + 300);
                    plotFrom = Math.max(from, plotTo - 300);
                }
                zoomed = true;
            }
        }
        this.chartFit={from:plotFrom,to:plotTo};
        if (this.chartView && measured.length) {
            var left=Math.max(plotFrom,Math.min(plotTo-30,this.chartView.from));
            var right=Math.min(plotTo,Math.max(left+30,this.chartView.to));
            if (right-left>=30 && right-left<plotTo-plotFrom) {
                plotFrom=left;plotTo=right;zoomed=true;
            } else {
                this.chartView=null;
            }
        }
        var zoomSpan=this.chartFit.to-this.chartFit.from;
        var visibleSpan=plotTo-plotFrom;
        this.chartZoom=visibleSpan>0?zoomSpan/visibleSpan:1;
        if (this.chartZoomIn) {this.chartZoomIn.disabled=!measured.length||visibleSpan<=30;}
        if (this.chartZoomOut) {this.chartZoomOut.disabled=!this.chartView;}
        if (this.chartZoomReset) {this.chartZoomReset.disabled=!this.chartView;}
        // Rescale the Y-axis for the actual plotted interval and focused
        // interface; never use an invisible series peak to flatten the view.
        var max=0;
        series.forEach(function(s){
            if (self.activeUid && self.activeUid!==s.uid) {return;}
            s.intervals.forEach(function(iv){
                if(iv.end>=plotFrom && iv.end<=plotTo && number(iv[direction])!==null) {
                    max=Math.max(max,iv[direction]);
                }
            });
        });
        var axis = F.niceAxis(max, 4), unit = F.pickUnit(axis.max);
        var W = 760, H = 280, L = 76, R = 22, T = 20, B = 48;
        var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', 'Historical '+(direction==='rx'?'download RX':'upload TX')+' throughput by interface. Drag to zoom, or focus the graph for interval measurements.');
        function node(tag, attrs, textValue) {
            var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
            Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
            if (textValue !== undefined) { e.textContent = textValue; }
            svg.appendChild(e); return e;
        }
        function x(t) { return L + (t - plotFrom) / Math.max(1, plotTo - plotFrom) * (W - L - R); }
        function y(v) { return T + (1 - v / Math.max(1, axis.max)) * (H - T - B); }
        axis.ticks.forEach(function (v) {
            node('line', {x1:L, x2:W-R, y1:y(v), y2:y(v), stroke:'var(--sa-grid)', 'stroke-width':1});
            node('text', {x:L-10, y:y(v)+5, 'text-anchor':'end', fill:'var(--text-primary)', 'font-size':15},
                 F.tick(v/unit.div));
        });
        node('text', {x:9, y:17, fill:'var(--text-primary)', 'font-size':14}, unit.name);
        var ticks = F.timeTicks(plotFrom,plotTo,6);
        ticks.ticks.forEach(function (t) {
            node('text',{x:x(t), y:H-13, 'text-anchor':'middle', fill:'var(--text-primary)', 'font-size':15},
                 F.timeTickLabel(t,ticks.step,plotTo-plotFrom));
        });
        // Observed disconnect/reconnect markers use only available journal
        // evidence, never infer outages from gaps in the rate series.
        var transitions=validArray((this.journal || {}).entries).filter(function(e){
            return e.kind==='wan_state' && number(e.timestamp)!==null &&
                e.timestamp>=plotFrom && e.timestamp<=plotTo &&
                (!self.activeUid || e.subject===self.activeUid) &&
                series.some(function(s){return s.uid===e.subject;});
        }).slice(0,12);
        transitions.forEach(function(e){
            var down=String((e.details || {}).current || '').toLowerCase()==='disconnected';
            var line=node('line',{x1:x(e.timestamp),x2:x(e.timestamp),
                y1:T,y2:H-B,'stroke-width':1.5,'stroke-dasharray':'5,4',
                stroke:down?'#d92332':'#168567',opacity:0.85});
            var title=document.createElementNS('http://www.w3.org/2000/svg','title');
            title.textContent=F.dateTime(e.timestamp)+' · '+e.subject+' · '+e.summary+
                ' (observed between collection samples)';
            line.appendChild(title);
        });
        series.forEach(function (s, i) {
            var color=s.color || COLORS[i % COLORS.length],
                focused=!self.activeUid || s.uid===self.activeUid;
            S.runs(s.intervals,direction).forEach(function (run) {
                var shown = run.filter(function (p) { return p.t >= plotFrom && p.t <= plotTo; });
                if (!shown.length) { return; }
                var d = shown.map(function (p,j) { return (j ? 'L' : 'M') +
                    x(p.t).toFixed(2) + ',' + y(p.v).toFixed(2); }).join(' ');
                node('path', {d:d, fill:'none', stroke:color, 'stroke-width':focused?3.1:2.1,
                    opacity:focused?1:0.12, 'stroke-linecap':'round', 'stroke-linejoin':'round'});
                shown.forEach(function (pt) {
                    node('circle',{cx:x(pt.t),cy:y(pt.v),r:focused?3.6:2.5,fill:color,
                        opacity:focused?1:0.18});
                });
            });
            var button=h('button',{type:'button',class:'ov-series-toggle'+
                    (self.activeUid===s.uid?' ov-series-focused':''),
                'aria-pressed':String(self.activeUid===s.uid),
                title:self.activeUid===s.uid?'Show all interfaces':'Focus this interface'},[
                    h('span',{class:'ov-linekey',style:'border-color:'+color}),
                    h('span',{text:s.label+(s.truncated?' (partial)':'')})
                ]);
            button.addEventListener('click',function(){
                self.activeUid=self.activeUid===s.uid?null:s.uid;
                self._drawChart(from,to);
            });
            self.chartLegend.appendChild(button);
        });
        this.chartHost.appendChild(svg);
        if(transitions.length) {
            this.chartHost.appendChild(h('p',{class:'ov-muted',text:
                transitions.length+' observed WAN disconnect/reconnect marker(s) in this view. '+
                'Changes occurred between observations; marker times indicate detection, not exact outage time.'}));
        }
        // One compact, shared line displays the exact visible date/time
        // range. On hover it temporarily shows measured interval details.
        // No empty instructional box or duplicate recorded/displayed labels.
        var rangeText=F.dateTime(plotFrom)+' – '+F.dateTime(plotTo);
        var tooltip=h('div',{class:'ov-chart-tooltip',hidden:true,role:'tooltip'});
        this.chartHost.appendChild(tooltip);
        var inspector=h('p',{class:'ov-history-coverage ov-chart-readout',
            'aria-live':'polite',text:rangeText});
        this.chartHost.appendChild(inspector);
        var marker = node('line',{x1:L,x2:L,y1:T,y2:H-B,class:'ov-chart-marker',visibility:'hidden'});
        var focusPoint = node('circle',{cx:L,cy:T,r:6,class:'ov-chart-focus',visibility:'hidden'});
        function hideHover() {
            inspector.textContent=rangeText; tooltip.hidden=true;
            marker.setAttribute('visibility','hidden');
            focusPoint.setAttribute('visibility','hidden');
        }
        function showHover(t,clientY) {
            var visible=series.filter(function(s){return !self.activeUid||s.uid===self.activeUid;});
            var candidates=[];
            visible.forEach(function(s){s.intervals.forEach(function(iv){
                if(number(iv.end)!==null && iv.end>=plotFrom && iv.end<=plotTo)candidates.push(iv);
            });});
            var iv=candidates.reduce(function(best,v){return !best||Math.abs(v.end-t)<Math.abs(best.end-t)?v:best;},null);
            if(!iv){hideHover();return;}
            var xpos=x(iv.end);
            U.clear(tooltip);
            tooltip.appendChild(h('strong',{text:F.dateTime(iv.start)+' – '+F.timeOnly(iv.end)}));
            tooltip.appendChild(h('div',{text:direction==='rx'?'Download (RX)':'Upload (TX)'}));
            visible.forEach(function(s){
                var sample=s.intervals.find(function(v){return v.start===iv.start&&v.end===iv.end;});
                tooltip.appendChild(h('div',{class:'ov-chart-tooltip-row'},[
                    h('span',{},[h('span',{class:'ov-linekey',style:'border-color:'+s.color}),h('span',{text:s.label})]),
                    h('strong',{text:sample&&number(sample[direction])!==null?F.rate(sample[direction]):'Unavailable'})
                ]));
            });
            tooltip.hidden=false;
            var rect=svg.getBoundingClientRect(),host=self.chartHost.getBoundingClientRect();
            var px=rect.left-host.left+xpos/W*rect.width;
            var tw=tooltip.offsetWidth, gap=14;
            var onRight=xpos>(L+W-R)/2;
            var target=onRight?px-gap-tw:px+gap;
            // Never clamp a popup back across the inspected point. On a
            // very narrow chart use the space below the plot instead.
            var fits=target>=0 && target+tw<=host.width;
            tooltip.style.left=(fits?target:Math.max(0,Math.min(target,host.width-tw)))+'px';
            tooltip.style.top=(fits?Math.max(0,rect.top-host.top+8):rect.bottom-host.top+4)+'px';
            marker.setAttribute('x1',xpos);marker.setAttribute('x2',xpos);
            marker.setAttribute('visibility','visible');
            focusPoint.setAttribute('visibility','hidden');
        }
        var overlay=node('rect',{x:L,y:T,width:W-L-R,height:H-T-B,fill:'transparent',
            class:'ov-chart-hit',tabindex:'0','aria-label':'Inspect historical throughput intervals'});
        // SVG-only selection box, driven by client pointer events. All
        // subsequent plot changes use already fetched series; no router I/O.
        var selection=node('rect',{class:'ov-chart-selection',
            x:L,y:T,width:0,height:H-T-B,visibility:'hidden',
            'pointer-events':'none'});
        var drag=null;
        function clampedX(e) {
            var rect=svg.getBoundingClientRect();
            return Math.max(L,Math.min(W-R,
                (e.clientX-rect.left)/Math.max(1,rect.width)*W));
        }
        function selectedTime(px) {
            return plotFrom+(px-L)/(W-L-R)*(plotTo-plotFrom);
        }
        function clearSelection() {
            drag=null;selection.setAttribute('visibility','hidden');
            selection.setAttribute('width',0);
        }
        overlay.addEventListener('pointerdown',function(e) {
            if(e.button!==0 || e.pointerType==='touch')return;
            drag={pointerId:e.pointerId,from:clampedX(e),to:clampedX(e)};
            selection.setAttribute('visibility','visible');
            selection.setAttribute('x',drag.from);
            selection.setAttribute('width',0);
            marker.setAttribute('visibility','hidden');
            focusPoint.setAttribute('visibility','hidden');
            if(overlay.setPointerCapture) {
                try { overlay.setPointerCapture(e.pointerId); }
                catch (_) { /* Synthetic events may not have an active pointer. */ }
            }
            e.preventDefault();
        });
        overlay.addEventListener('pointermove',function(e) {
            if (drag) {
                if(e.pointerId!==drag.pointerId)return;
                drag.to=clampedX(e);
                selection.setAttribute('x',Math.min(drag.from,drag.to));
                selection.setAttribute('width',Math.abs(drag.to-drag.from));
                return;
            }
            showHover(selectedTime(clampedX(e)),e.clientY);
        });
        overlay.addEventListener('pointerup',function(e) {
            if(!drag || drag.pointerId!==e.pointerId)return;
            var start=drag.from,end=clampedX(e);
            var pixelSpan=Math.abs(end-start);
            var newFrom=selectedTime(Math.min(start,end));
            var newTo=selectedTime(Math.max(start,end));
            clearSelection();
            if(overlay.hasPointerCapture && overlay.hasPointerCapture(e.pointerId)) {
                overlay.releasePointerCapture(e.pointerId);
            }
            // A click or incidental tiny drag is just a point inspection.
            // Reject selections too short for meaningful historical intervals.
            if(pixelSpan<8 || newTo-newFrom<30) {
                showHover(selectedTime(end),e.clientY);return;
            }
            self.chartView={from:newFrom,to:newTo};
            self._drawChart(from,to);
        });
        overlay.addEventListener('pointercancel',clearSelection);
        overlay.addEventListener('lostpointercapture',clearSelection);
        overlay.addEventListener('pointerleave',function(){
            if(!drag)hideHover();
        });
        overlay.addEventListener('blur',hideHover);
        overlay.addEventListener('focus',function(){showHover(plotTo);});
        overlay.addEventListener('keydown',function(e){
            if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
            e.preventDefault();
            var active=series.filter(function(s){return s.uid===self.activeUid;})[0]||series[0],ivs=active?active.intervals:[];
            var usable=ivs.filter(function(iv){return iv.end>=plotFrom&&iv.end<=plotTo;});
            if(!usable.length)return;
            var current=self._hoverIndex||0;
            current=Math.max(0,Math.min(usable.length-1,current+(e.key==='ArrowRight'?1:-1)));
            self._hoverIndex=current;showHover(usable[current].end);
        });
        if (series.every(function (s) {
            return !s.intervals.some(function(iv){return number(iv[direction])!==null;});
        })) {
            var intervalCount = series.reduce(function (n,s) { return n+s.intervals.length; },0);
            var fetched = series.reduce(function (n,s) { return n+(s.fetched || 0); },0);
            var unplaced = series.reduce(function (n,s) { return n+(s.unplaced || 0); },0);
            var explanation = !intervalCount ?
                'No stored throughput intervals for these interfaces in this history window.' :
                'Received '+fetched+' rates; '+intervalCount+' timestamped, '+unplaced+
                ' without usable timestamps. None contains a valid '+
                (direction==='rx'?'RX':'TX')+' measurement.';
            this.chartHost.appendChild(h('p',{class:'ov-muted',text:explanation}));
            var problems = {};
            series.forEach(function (s) {
                s.intervals.forEach(function (iv) {
                    if (iv.rx !== null || iv.tx !== null) {return;}
                    var why=iv.rxStatus===iv.txStatus ? iv.rxStatus : iv.rxStatus+' / '+iv.txStatus;
                    problems[why]=(problems[why]||0)+1;
                });
            });
            var reasonText = Object.keys(problems).sort(function (a,b) {return problems[b]-problems[a];})
                .slice(0,3).map(function (k) {return k+': '+problems[k];}).join(' · ');
            if (reasonText) {this.chartHost.appendChild(h('p',{class:'ov-muted',text:'Rate validity: '+reasonText}));}
            if (!fetched && !series.some(function (s) {return s.error;})) {
                this.chartHost.appendChild(h('p',{class:'ov-muted',text:
                    'Throughput needs at least two saved interface counter observations in this window.'}));
            }
        }
        var failed = series.filter(function (s) { return s.error; });
        if (failed.length) { this.chartHost.appendChild(h('p',{class:'ov-muted',text:failed.length+' interface history request(s) failed. Others remain visible.'})); }
    };
    root.SdwanOverview = Overview;
}(window));