const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
global.window = global;
require('../dashboard/js/flood-scenarios.js');
require('../dashboard/js/meppadi-routing.js');
require('../dashboard/js/meppadi-water.js');

const sites = JSON.parse(fs.readFileSync(__dirname + '/../dashboard/data/raw/infrastructure/safe_havens.geojson'))
    .features.map(f => ({...f.properties, lngLat: f.geometry.coordinates}));

for (const [id, start] of [['darbhanga', [85.8948437, 26.1449715]], ['dhemaji', [94.5578723, 27.4779891]]]) {
    test(id + ' town routes stay on the packaged network and fail closed for flood and coverage gaps', () => {
        const t = FloodScenarios.decodeTerrain(require('../dashboard/data/sim/' + id + '_terrain.json'));
        const net = require('../dashboard/data/routing/' + id + '.json');
        const graph = MeppadiRouting.create(net, sites, t);
        assert.ok(graph.camps.length >= 2);
        assert.equal(net.barrierCoverage, 'full');
        assert.ok(graph.camps.every(c => c.candidate && c.status === 'unconfirmed' &&
            c.village_id === id && (c.access.gap_m <= 35 || (c.osm === 'node/7150745466' && c.unmapped_entrance && c.access.gap_m <= 75)) && c.osm && !c.past_camp_source));
        const row = new Uint16Array(t.nx * t.ny).fill(65535);
        const storm = { step: 900, end: 86400, next: Array(97).fill(row) };
        const route = graph.plan(start, 0, storm).routes[0];
        assert.ok(route.metres > 100);
        const other = id === 'dhemaji' ? [94.5712432, 27.4610655] : [85.8950082, 26.1569797];
        const second = graph.plan(other, 0, storm).routes[0];
        assert.notEqual(route.camp.id, second.camp.id);
        if (id === 'dhemaji') assert.equal(second.camp.unmapped_entrance, true);
        assert.deepEqual(route.path.at(-1), net.nodes[route.camp.stop]);
        assert.equal(graph.plan([net.bounds[0] - 0.00001, start[1]], 0, storm).error, 'far');
        row[t.toCell(...start)] = 0;
        assert.equal(graph.plan(start, 0, storm).error, 'hazard');
        assert.throws(() => MeppadiRouting.create(net, sites, {...t, id:'wayanad_meppadi'}), /Wrong routing area/);
        assert.equal(fs.statSync(__dirname + '/../dashboard/data/sim/' + id + '_relief.bin').size,
            t.nx * t.ny * MeppadiWater.scale ** 2);
    });
}
