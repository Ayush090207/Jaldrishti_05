const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
global.window = global;
require('../dashboard/js/flood-scenarios.js');
require('../dashboard/js/meppadi-routing.js');
require('../dashboard/js/shelter-status.js');
const { assess, inventory, depthAt } = ShelterStatus;

test('always provides assumptions for mapped sites without replacing partial records', () => {
    for (const site of sites) {
        const s = assess(site);
        assert.ok(s.capacity > 0 && s.food > 0 && s.water > 0, site.id);
    }
    const site = {id:'MPD14'};
    const s = assess(site);
    assert.deepEqual([s.assumed, s.capacity, s.food, s.water, s.supplies], [true, 120, 125, 130, 'Enough']);
    assert.deepEqual(site, {id:'MPD14'});
    assert.equal(assess({...site, capacity:40}).supplies, 'Unknown');
    assert.equal(assess({...site, supplies:{food:20}}).capacity, null);
    assert.equal(assess({id:'other'}).assumed, false);
});

test('uses total capacity for one day of supplies and ignores occupancy', () => {
    const record = {id:'MPD14', capacity:40, supplies:{food:36, water:35}};
    assert.equal(assess(record).supplies, 'Shortage');
    assert.equal(assess({...record, supplies:{food:40, water:40}}).supplies, 'Enough');
    assert.deepEqual(assess({...record, occupancy:40}), assess(record));
    assert.equal(assess({...record, capacity:0}).eligible, false);
    assert.equal(assess({...record, supplies:{food:35}}).supplies, 'Shortage');
    assert.equal(assess({...record, supplies:{food:40}}).supplies, 'Unknown');
});

test('flood information covers the site and street approach at the selected time', () => {
    const bracket = { f0:{depth:[0, 40]}, f1:{depth:[0, 160]}, a:0.5 };
    assert.equal(depthAt([0,1], bracket), 0.1);
    assert.equal(depthAt([0,-1], bracket), null);
    assert.equal(assess({}, depthAt([0,1], bracket)).eligible, false);
    assert.equal(assess({}, 0.05).flood, 'Shallow water');
    assert.equal(assess({}, null).flood, 'Unknown');
});

const sites = JSON.parse(fs.readFileSync(__dirname + '/../dashboard/data/raw/infrastructure/safe_havens.geojson'))
    .features.map(f=>({...f.properties,lngLat:f.geometry.coordinates}));
for (const [id, point] of [['wayanad_meppadi',[76.132,11.5529]],['darbhanga',[85.8948437,26.1449715]],['dhemaji',[94.5584141,27.4688201]]]) {
    test(id + ' compares routes from one point and excludes zero-capacity or flooded destinations', () => {
        const t = FloodScenarios.decodeTerrain(require('../dashboard/data/sim/' + id + '_terrain.json'));
        const net = require('../dashboard/data/routing/' + id.replace('wayanad_', '') + '.json');
        const graph = MeppadiRouting.create(net, sites, t);
        const f0 = {depth:new Uint16Array(t.nx*t.ny)};
        const hazard = {step:900,end:86400,next:Array(97).fill(new Uint16Array(t.nx*t.ny).fill(65535))};
        const initial = inventory(graph.camps, {f0,f1:f0,a:0});
        const plan = inv => graph.plan(point, 0, hazard, inv);
        const routes = plan(initial).routes;
        assert.ok(routes.length >= 2 && routes.length <= 3);
        assert.equal(new Set(routes.map(r => r.camp.id)).size, routes.length);
        assert.ok(routes.every(r => r.status.capacity && r.status.food && r.status.water));
        const first = routes[0].camp.id;
        const second = routes[1].camp.id;
        const stocked = {capacity:80, supplies:{food:80, water:80}};
        const empty = new Map(graph.camps.map(c => [c.id, assess({capacity:0}, 0)]));
        assert.equal(plan(empty).error, 'capacity');
        assert.deepEqual(graph.guides(0,hazard,empty), []);
        const pair = new Map(empty);
        pair.set(first, assess({...stocked,supplies:{food:0, water:50}},0));
        pair.set(second, assess(stocked,0));
        assert.equal(plan(pair).routes[0].camp.id, second);
        pair.set(second, assess(stocked,0.11));
        assert.deepEqual(plan(pair).routes.map(r=>r.camp.id), [first]);
    });
}
