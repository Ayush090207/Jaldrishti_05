/* A focused mode on the existing map. Only the walking layers and pins
 * belong to this view. The water tiles and scenario stay with FloodRender. */
(function (global) {
    'use strict';

    const $ = id => document.getElementById(id);
    const { AREA, create, forecast } = MeppadiRouting;
    const EMPTY = { type: 'FeatureCollection', features: [] };
    const EXAMPLES = { walkTown: [76.132, 11.5529], walkNorth: [76.1221, 11.563] };
    const ERRORS = {
        far: ['Outside walking coverage', 'Select a point in Meppadi within 200 m of a mapped street.'],
        barrier: ['Choose an outdoor starting point', 'This point overlaps a mapped building, waterway or other barrier. Try the entrance outside.'],
        blocked: ['No clear way to the street', 'No connection within 200 m passed the terrain, obstacle and storm checks. Try another outdoor location.'],
        hazard: ['Start in a risk area', 'Water or elevated risk affects this point. Choose a different starting point.'],
        closed: ['No suitable shelter found', 'No mapped camp passes the checks for the rest of this storm.'],
        disconnected: ['No connected walking route', 'No route reaches a suitable camp in time without a crossing, a gap in the streets or a risk area.'],
        horizon: ['Too little forecast time', 'Move the storm clock earlier to check a complete walk.']
    };
    const line = coordinates => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
    const duration = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 550;
    const lengthText = m => m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m';
    const coordinates = xy => xy[1].toFixed(6) + ', ' + xy[0].toFixed(6);
    let map, saved, session = 0, dataPromise, data, graph, hazard, forecastRun, preparing;
    let point, result, choice, pins = [], failure, hintsFor;

    function setArea(area) {
        const entry = $('btnFindRescue');
        if (area === AREA) {
            $('btnHidePanels').before(entry);
            entry.textContent = 'Find shelter';
        } else {
            $('btnResetView').after(entry);
            entry.textContent = 'Plan evacuation route';
            graph = hazard = forecastRun = null;
        }
    }

    async function read(path) {
        const res = await fetch(path, { cache: 'no-cache' });
        if (!res.ok) throw new Error(path + ' unavailable');
        return res.json();
    }

    function layers() {
        hintsFor = null;
        map.addSource('walk-streets', { type: 'geojson', data: EMPTY, tolerance: 0 });
        map.addSource('walk-route', { type: 'geojson', data: EMPTY, tolerance: 0, maxzoom: 19 });
        map.addSource('walk-approach', { type: 'geojson', data: EMPTY, tolerance: 0, maxzoom: 19 });
        function stroke(id, source, color, width, opacity) {
            map.addLayer({ id, source, type: 'line',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity }
            });
        }
        const ramp = (low, high) => ['interpolate', ['linear'], ['zoom'], 11, low, 16, high];
        stroke('walk-hints', 'walk-streets', '#fff6ce', ramp(0.7, 4), ramp(0.18, 0.78));
        stroke('walk-link-outline', 'walk-approach', '#252014', 8, 0.9);
        stroke('walk-link', 'walk-approach', '#ffda80', 4, 1);
        map.setPaintProperty('walk-link', 'line-dasharray', [1, 2]);
        stroke('walk-outline', 'walk-route', '#062d32', 10, 0.96);
        stroke('walk-trace', 'walk-route', '#57ffcc', 5.5, 1);
    }

    function showGuide() {
        const st = FloodSim.state;
        const source = map.getSource('walk-streets');
        if (!source || failure) return;
        const key = hazard ? st.runId + '/' + st.t : 'pending/' + st.runId;
        if (key === hintsFor) return;
        hintsFor = key;
        // At storm onset the plain street map helps users select a point
        // while the worker finishes. Never draw unchecked hints over a storm.
        const paths = hazard ? graph.guides(st.t, hazard) : st.t === 0
            ? data.streets.map(street => street.nodes.map(id => data.nodes[id])) : [];
        source.setData({ type: 'FeatureCollection', features: paths.map(line) });
    }

    function pin(location, label, kind) {
        const el = document.createElement('div');
        el.className = 'walk-pin walk-pin--' + kind;
        el.textContent = label;
        pins.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(location).addTo(map));
    }

    function clearPath() {
        for (const marker of pins) marker.remove();
        pins = [];
        const source = map.getSource('walk-route');
        if (source) source.setData(EMPTY);
        if (map.getSource('walk-approach')) map.getSource('walk-approach').setData(EMPTY);
        $('walkInfo').hidden = true;
        $('walkDetails').setAttribute('aria-expanded', 'false');
        $('walkDetails').textContent = 'Details';
        $('walkCard').scrollTop = 0;
    }

    function fit(path) {
        const bounds = new maplibregl.LngLatBounds();
        for (const xy of path) bounds.extend(xy);
        const height = map.getContainer().clientHeight;
        const bottom = Math.min($('walkCard').offsetHeight + 65, height * 0.57);
        map.stop();
        map.fitBounds(bounds, { bearing: 0, pitch: 0, maxZoom: 16.8, duration: duration(),
            padding: { left: 82, right: 82, top: Math.min(142, height * 0.23), bottom } });
    }

    function overview() {
        const close = saved.zoom >= 13;
        map.stop();
        map.easeTo({ center: close ? saved.center : [76.1314, 11.5547],
            zoom: close ? saved.zoom : (innerWidth < 600 ? 14 : 14.45), pitch: 0, bearing: 0,
            padding: { top: 0, left: 0, bottom: 0, right: 0 }, duration: duration() });
    }

    function status(kicker, title, text, mode = 'choose') {
        $('walkKicker').textContent = kicker;
        $('walkTitle').textContent = title;
        $('walkText').textContent = text;
        $('walkExamples').hidden = mode !== 'choose';
        $('walkOptions').hidden = mode !== 'result';
        $('walkCard').classList.toggle('walk-warning', mode === 'error' || !!result?.error);
    }

    function showDetails(route) {
        const box = $('walkInfo'), camp = route.camp;
        box.replaceChildren();
        function paragraph(text) {
            const p = document.createElement('p');
            p.textContent = text;
            box.append(p);
        }
        paragraph('Start · ' + coordinates(route.approach[0]));
        if (route.gap >= 1) paragraph('Estimated walk to the street · ' + lengthText(route.gap) +
            '. The dashed line may cross unmapped obstacles or private land. Confirm access locally.');
        const steps = document.createElement('ol');
        const types = { steps: 'Steps', footway: 'Footpath', path: 'Path', service: 'Service road', residential: 'Residential street' };
        for (const { street, metres } of route.legs) {
            const item = document.createElement('li');
            item.textContent = (street.name || types[street.kind] || 'Local road') + ' · ' + lengthText(metres);
            steps.append(item);
        }
        box.append(steps);
        paragraph('Street endpoint · ' + coordinates(camp.access.coordinates) + ' · ' + camp.access.gap_m + ' m from the mapped grounds. Gate access is unverified.');
        paragraph('Campus location · ' + coordinates(camp.location) + '. Opening and capacity are unknown.');
        paragraph('Walking times are estimates. Flood cells are about 100 m wide and can miss flooded streets. This preview excludes mapped water crossings and high-risk areas. Follow local authorities in an emergency.');
        const evidence = document.createElement('a');
        evidence.textContent = 'Past relief camp record ↗';
        evidence.href = camp.past_camp_source;
        evidence.target = '_blank';
        evidence.rel = 'noopener';
        box.append(evidence);
    }

    function draw(reframe) {
        clearPath();
        if (result.error) {
            if (result.start) pin(result.start, 'Start', 'start');
            if (reframe && result.start) map.easeTo({ center: result.start, zoom: 15, duration: duration() });
            status('Meppadi · Simulation', ...ERRORS[result.error]);
            return;
        }
        const route = result.routes[choice], path = route.path;
        const last = path[path.length - 1];
        if (path.length > 1) map.getSource('walk-route').setData(line(path));
        if (route.gap > 0) map.getSource('walk-approach').setData(line(route.approach));
        if (route.metres > 40) pin(route.approach[0], 'Start', 'start');
        pin(last, 'Camp approach', 'camp');
        const minutes = Math.ceil(route.seconds / 60);
        const summary = minutes ? '≈ ' + minutes + ' min walk  ·  ' + lengthText(route.metres) : 'At the camp approach';
        const offset = route.gap >= 1 ? 'Dashed line · ' + lengthText(route.gap) + ' estimated to the street. ' : '';
        status('Simulation  ·  ' + summary, route.camp.name,
            offset + 'Past relief camp. Check road access and opening with local officials.', 'result');
        $('walkNext').hidden = result.routes.length < 2;
        $('walkNext').textContent = choice ? 'Next shelter' : 'Other shelter';
        showDetails(route);
        if (reframe) fit(route.approach.concat(path));
    }

    function updateClock() {
        const { t, scenario: sc } = FloodSim.state;
        const time = $('walkTime');
        time.disabled = !hazard || sc?.villageId !== AREA;
        if (sc?.villageId !== AREA) { $('walkHour').textContent = '…'; return; }
        time.max = sc.tEnd;
        time.step = sc.frameEvery;
        time.value = t;
        const fmt = v => String(Math.floor(v)).padStart(2, '0');
        $('walkHour').textContent = 'T+' + fmt(t / 3600) + ':' + fmt(t / 60 % 60);
        time.setAttribute('aria-valuetext', $('walkHour').textContent);
    }

    function refresh(reframe = true) {
        if (!saved) return;
        const st = FloodSim.state;
        updateClock();
        result = null;
        choice = 0;
        if (failure) {
            clearPath();
            status('Route unavailable', failure, 'Return to the dashboard and retry. No route can be checked yet.', 'error');
        } else if (!data || !map.getSource('walk-route')) {
            status('Meppadi · Simulation', 'Loading streets…', 'You can already tap your starting point.', 'loading');
        } else if (hazard && st.t + hazard.step > hazard.end) {
            result = { error: 'horizon' };
            draw(false);
            $('walkExamples').hidden = true;
        } else if (!point) {
            clearPath();
            status('Meppadi · Walking simulation', 'Where are you starting?',
                hazard ? 'Tap an outdoor location. We’ll look for a way to a street within 200 m. Flood estimates use a 100 m grid.'
                    : 'Tap an outdoor location or choose a starting point. The simulation is still checking routes.');
        } else if (!hazard || forecastRun !== st.runId || st.scenario?.villageId !== AREA) {
            clearPath();
            pin(point, 'Start', 'start');
            const progress = st.scenario?.villageId === AREA ? Math.floor((st.frames.at(-1)?.t || 0) / st.scenario.tEnd * 100) : 0;
            status('Meppadi · Simulation', 'Checking the storm forecast…',
                st.done ? 'Checking streets and shelter grounds for flood risk.' : 'Simulating 24 hours of rain · ' + Math.max(0, progress) + '%', 'loading');
        } else {
            result = graph.plan(point, st.t, hazard);
            draw(reframe);
        }
        if (map.getLayer('walk-hints')) {
            const show = !failure && !result?.routes;
            map.setLayoutProperty('walk-hints', 'visibility', show ? 'visible' : 'none');
            if (show) showGuide();
        }
    }

    function choose(xy) {
        point = xy;
        refresh();
    }

    function click(e) { choose([e.lngLat.lng, e.lngLat.lat]); }

    async function prepare(attempt = 0) {
        const st = FloodSim.state, token = session, run = st.runId;
        if (!saved || failure || !data || !st.done || st.scenario?.villageId !== AREA ||
            forecastRun === run || preparing === run) return;
        if (!FloodGrid.ready) {
            if (attempt >= 100) {
                failure = 'Risk grid unavailable';
                refresh();
                return;
            }
            setTimeout(() => { if (session === token && st.runId === run) prepare(attempt + 1); }, 150);
            return;
        }
        const current = () => token === session && run === FloodSim.state.runId;
        preparing = run;
        try {
            const network = create(data, st.facilityCells, st.terrain);
            if (!network.camps.length) throw new Error('No matching camp and street records');
            const risk = await forecast(st, FloodGrid, current);
            if (!current()) return;
            graph = network;
            hazard = risk;
            forecastRun = run;
        } catch (err) {
            if (!current()) return;
            console.error('Meppadi risk check failed', err);
            failure = 'Could not check flood risk';
        }
        if (current()) {
            preparing = null;
            refresh();
        }
    }

    async function open(m) {
        map = m;
        const token = ++session;
        failure = point = result = null;
        saved = { center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(),
            bearing: map.getBearing(), padding: map.getPadding(), grid: FloodGrid.visible,
            water: FloodRender.get('water'), playing: FloodSim.state.playing };
        OpsUI.stopTour();
        FloodSim.pause();
        FloodGrid.setVisible(false);
        FloodRender.set('water', true);
        document.body.classList.add('walking');
        $('hud').inert = true;
        $('walkView').hidden = false;
        $('walkBack').focus();
        map.on('click', click);
        overview();
        refresh();
        try {
            if (!dataPromise) dataPromise = read('data/routing/meppadi.json?v=2');
            data = await dataPromise;
            if (data.barrierCoverage !== 'full') throw new Error('Outdated obstacle data');
            if (token !== session) return;
            layers();
            refresh();
            prepare();
        } catch (err) {
            dataPromise = null;
            if (token !== session) return;
            console.error('Meppadi network unavailable', err);
            failure = 'Could not load streets and camps';
            refresh();
        }
    }

    function close() {
        ++session;
        const { grid, water, playing, ...camera } = saved;
        saved = preparing = point = result = null;
        map.off('click', click);
        clearPath();
        for (const id of ['walk-hints', 'walk-outline', 'walk-trace', 'walk-link', 'walk-link-outline']) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of ['walk-streets', 'walk-route', 'walk-approach']) if (map.getSource(id)) map.removeSource(id);
        document.body.classList.remove('walking');
        $('hud').inert = false;
        $('walkView').hidden = true;
        FloodGrid.setVisible(grid);
        FloodRender.set('water', water);
        map.stop();
        map.easeTo({ ...camera, duration: duration() });
        $('btnFindRescue').focus({ preventScroll: true });
        if (playing && appState.currentVillageId === AREA) FloodSim.play();
    }

    function init(area) {
        setArea(area);
        $('walkBack').onclick = () => toggleRescueMode();
        $('walkNew').onclick = () => { choose(null); overview(); };
        for (const [id, xy] of Object.entries(EXAMPLES)) $(id).onclick = () => choose(xy);
        $('walkNext').onclick = () => {
            choice = (choice + 1) % result.routes.length;
            draw(true);
        };
        $('walkDetails').onclick = () => {
            const open = $('walkInfo').hidden;
            $('walkInfo').hidden = !open;
            $('walkDetails').setAttribute('aria-expanded', String(open));
            $('walkDetails').textContent = open ? 'Close details' : 'Details';
        };
        $('walkTime').oninput = e => FloodSim.seek(Number(e.target.value));
        document.addEventListener('keydown', e => {
            if (saved && e.key === 'Escape') toggleRescueMode();
        });
        FloodSim.on('scenario', () => {
            graph = hazard = forecastRun = preparing = null;
            if (saved) { failure = null; refresh(); }
        });
        FloodSim.on('frame', ({ k }) => {
            if (saved && point && !hazard && k % 5 === 0) refresh(false);
        });
        FloodSim.on('done', () => prepare());
        FloodSim.on('time', () => {
            if (saved && hazard) refresh();
        });
        FloodSim.on('error', () => {
            if (saved) { failure = 'Storm forecast unavailable'; refresh(); }
        });
    }

    global.MeppadiView = { init, setArea, open, close, get active() { return !!saved; } };
})(window);
