// Run with node --test tests/meppadi-routing.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
require('../dashboard/js/flood-scenarios.js');
require('../dashboard/js/meppadi-routing.js');
const { create, forecast, AREA } = MeppadiRouting;
const read = file => JSON.parse(fs.readFileSync(path.join(__dirname, '../dashboard/data', file)));
const xy = (x, y = 0) => [76.13 + x / 109080, 11.55 + y / 110620];

function example(modify = () => {}) {
    const nodes = [xy(0), xy(20), xy(40), xy(60), xy(20, 20), xy(40, 20), xy(60, 20)];
    const net = {
        area: AREA, nodes, stops: { school: 3 }, barriers: [],
        streets: [{ id: 1, nodes: [0, 1, 2, 3] }, { id: 2, nodes: [1, 4, 5, 6, 3] }]
    };
    const t = {
        id: AREA, nx: 4, ny: 2, slope: new Float32Array(8), mask: new Uint8Array(8).fill(1),
        toCell(lng, lat) {
            const x = Math.round((lng - 76.13) * 109080 / 20);
            const y = Math.round((lat - 11.55) * 110620 / 20);
            return x < 0 || x > 3 || y < 0 || y > 1 ? -1 : x + y * 4;
        }
    };
    const school = {
        id: 'school', village_id: AREA, type: 'shelter', past_camp_source: 'record', status: 'unconfirmed',
        campus_bounds: [nodes[3], nodes[3]], lngLat: nodes[3],
        access: { gap_m: 0, way: 1, coordinates: nodes[3], frontage: nodes[3] }
    };
    modify(net, school, t);
    const hazard = { step: 30, end: 180, next: Array.from({ length: 7 }, () => new Uint16Array(8).fill(65535)) };
    return { graph: create(net, [school], t), hazard, nodes, t };
}

test('projects the start on a mapped road and ends at the street approach', () => {
    const { graph, hazard, nodes } = example();
    const { routes } = graph.plan(xy(5, 3), 0, hazard);
    assert.deepEqual(routes[0].path, [xy(5), nodes[1], nodes[2], nodes[3]]);
    assert.deepEqual(routes[0].approach, [xy(5, 3), xy(5)]);
    assert.equal(Math.round(routes[0].metres), 58); // 3 m to the road + 55 m along it
    assert.equal(Math.round(routes[0].gap), 3);
    assert.equal(graph.plan(xy(150), 0, hazard).error, 'far');
    assert.equal(graph.plan(xy(0), 180, hazard).error, 'horizon');
    assert.deepEqual(graph.guides(180, hazard), []);
});

test('prefers shorter walking distance even when a longer path is faster', () => {
    const {graph, hazard, nodes} = example(net => {
        net.streets[0].kind = 'steps';
        net.nodes[4] = xy(20, 2);
        net.nodes[5] = xy(40, 2);
        net.nodes[6] = xy(60, 2);
    });
    const r = graph.plan(nodes[0], 0, hazard).routes[0];
    assert.equal(Math.round(r.metres), 60);
    assert.deepEqual(r.path, nodes.slice(0, 4));
});

test('a future closure diverts the walk, and the guide omits the blocked road', () => {
    const { graph, hazard, nodes } = example();
    hazard.next[0][2] = 2; // unavailable by t=60, crossing would finish after the last clear frame
    const path = graph.plan(nodes[0], 0, hazard).routes[0].path;
    assert.deepEqual(path, [0, 1, 4, 5, 6, 3].map(i => nodes[i]));
    // A walker already at node 2 can still leave before the closure.
    assert.ok(graph.guides(0, hazard).flat().includes(nodes[2]));
    hazard.next[0][2] = 1;
    assert.ok(!graph.guides(0, hazard).flat().includes(nodes[2]));
    hazard.next[0][5] = 1;
    assert.equal(graph.plan(nodes[0], 0, hazard).error, 'disconnected');
    assert.ok(!graph.guides(0, hazard).flat().includes(nodes[0]));
    hazard.next[0][3] = 6;
    assert.equal(graph.plan(nodes[0], 0, hazard).error, 'closed');
});

test('cannot jump a barrier or use a disconnected street as a shortcut', () => {
    const { graph, hazard } = example(net => {
        net.barriers.push([xy(1, 1), xy(8, 1), xy(8, 2), xy(1, 2), xy(1, 1)]);
        net.streets = [{ id: 1, nodes: [2, 3] }, { id: 2, nodes: [0, 1] }];
    });
    // The direct approach to the connected street passes above the small obstacle.
    const route = graph.plan(xy(4, 3), 0, hazard).routes[0];
    assert.deepEqual(route.approach, [xy(4, 3), xy(40)]);
    assert.deepEqual(route.path, [xy(40), xy(60)]);
    const fenced = example(net => {
        net.barriers.push([xy(-20, 1), xy(80, 1), xy(80, 2), xy(-20, 2), xy(-20, 1)]);
        net.streets = [net.streets[0]];
    });
    assert.equal(fenced.graph.plan(xy(4, 3), 0, hazard).error, 'blocked');
    assert.equal(graph.plan(xy(4, 1.5), 0, hazard).error, 'barrier');
    assert.equal(graph.plan(xy(4), 0, hazard).error, 'disconnected');
});

test('compares separate screened street approaches from an outdoor tap and ranks capacity within a distance band', () => {
    let network, school;
    const {t, hazard, nodes} = example((net, site) => {
        network = net;
        school = site;
        net.streets[1].nodes = [4,5,6];
        net.stops.clinic = 6;
    });
    const clinic = {...school, id:'clinic', campus_bounds:[nodes[6],nodes[6]], lngLat:nodes[6],
        access:{gap_m:0, way:2, coordinates:nodes[6], frontage:nodes[6]}};
    const graph = create(network, [school,clinic], t);
    const inventory = new Map([['school',{eligible:true,capacity:45,supplies:'Enough'}],
        ['clinic',{eligible:true,capacity:100,supplies:'Enough'}]]);
    const plan = point => graph.plan(point, 0, hazard, inventory).routes;
    const start = xy(20,5);
    const routes = plan(start);
    assert.deepEqual(routes.map(r => r.camp.id), ['clinic','school']);
    assert.deepEqual(routes.map(r => Math.round(r.metres)), [55,45]);
    assert.deepEqual(routes.map(r => r.approach), [[start,nodes[4]],[start,nodes[1]]]);
    assert.deepEqual(plan(nodes[1]).map(r=>r.camp.id), ['school']);
    inventory.get('clinic').capacity = 45;
    assert.equal(plan(start)[0].camp.id, 'school');
});

test('requires camp evidence, nonzero holding capacity and a matching nearby approach', () => {
    for (const update of [
        p => p.type = 'hospital', p => p.status = 'closed', p => p.access.gap_m = 15,
        p => p.access.way = 99, p => p.access = null, p => p.past_camp_source = null,
        p => p.capacity = 0
    ]) {
        const { graph } = example((_, p) => update(p));
        assert.equal(graph.camps.length, 0);
    }
});

test('reads water, speed and risk snapshots without changing them or the simulation clock', async () => {
    const { t } = example();
    const frames = Array.from({ length: 3 }, (_, k) => ({
        k, t: k * 600, depth: new Uint16Array(8), u: new Int8Array(8), v: new Int8Array(8)
    }));
    frames[1].depth[1] = 100;
    frames[2].depth[2] = 55;
    frames[2].u[2] = 6;
    const state = {
        t: 237, done: true, terrain: t, frames,
        scenario: { villageId: AREA, frameEvery: 600, tEnd: 1200, tStart: 0, cumRain: [0, 0, 0], rainWeight: new Float32Array(8) }
    };
    const original = structuredClone(frames);
    const grid = { markHighRisk(k, blocked) { if (k === 0) blocked[4] = 1; } };
    const hazard = await forecast(state, grid);
    assert.equal(hazard.next[0][1], 1);
    assert.equal(hazard.next[0][2], 2);
    assert.equal(hazard.next[0][4], 0);
    assert.equal(hazard.next[1][4], 65535);
    assert.deepEqual(state.frames, original);
    assert.equal(state.t, 237);
    await assert.rejects(forecast({ ...state, done: false }, grid));
    assert.equal(await forecast(state, grid, () => false), null);
});

test('a short surge between ten-minute snapshots closes the interval for a walk', async () => {
    const { t } = example();
    const frames = [0, 600, 671.2, 703, 1200].map((time, k) => ({
        t: time, k, depth: new Uint16Array(8), u: new Int8Array(8), v: new Int8Array(8)
    }));
    frames[2].depth[1] = 350;
    const state = { t: 0, terrain: t, frames, done: true, scenario: {
        villageId: AREA, frameEvery: 600, tEnd: 1200, tStart: 0, cumRain: [0, 0, 0], rainWeight: new Float32Array(8)
    } };
    const grid = { markHighRisk(k, blocked) { if (k === 3) blocked[7] = 1; } };
    const result = await forecast(state, grid);
    assert.equal(result.next.length, 3);
    assert.equal(result.next[1][1], 2);
    assert.equal(result.next[1][7], 2);
    assert.equal(result.next[2][1], 65535);
    frames[1].t = 591;
    await assert.rejects(forecast(state, grid), /Missing flood snapshot/);
});

test('packaged Meppadi graph uses shared OSM junctions and real camp frontages', () => {
    const net = read('routing/meppadi.json');
    const sites = read('raw/infrastructure/safe_havens.geojson').features.map(f => ({
        ...f.properties, lngLat: f.geometry.coordinates
    }));
    const terrain = FloodScenarios.decodeTerrain(read('sim/wayanad_meppadi_terrain.json'));
    const graph = create(net, sites, terrain);
    const hazard = { step: 600, end: 86400, next: Array(145).fill(new Uint16Array(terrain.nx * terrain.ny).fill(65535)) };
    const result = graph.plan([76.132, 11.5529], 0, hazard);
    assert.ok(result.routes.length >= 2);
    assert.ok(graph.camps.filter(c => c.past_camp_source).length >= 5);
    assert.ok(graph.camps.some(c => c.type === 'hospital'));
    const north = graph.plan([76.1221, 11.563], 0, hazard);
    assert.notEqual(north.routes[0].camp.id, result.routes[0].camp.id);
    for (const r of [result, north]) {
        assert.ok(r.routes.every((route, i) => !i || r.routes[i-1].metres <= route.metres));
    }
    const edges = new Set();
    for (const street of net.streets) {
        street.nodes.slice(1).forEach((b, i) => {
            const a = street.nodes[i];
            edges.add(a + '/' + b);
            edges.add(b + '/' + a);
        });
    }
    const ids = new Map(net.nodes.map((xy, i) => [xy, i]));
    for (const route of result.routes) {
        if (route.camp.type === 'shelter') assert.ok(route.camp.past_camp_source);
        else assert.ok(route.camp.candidate && route.camp.osm && !route.camp.past_camp_source);
        assert.equal(route.camp.village_id, AREA);
        assert.deepEqual(route.path.at(-1), route.camp.access.coordinates);
        for (let i = 2; i < route.path.length; i++) {
            assert.ok(edges.has(ids.get(route.path[i - 1]) + '/' + ids.get(route.path[i])));
        }
    }
});
