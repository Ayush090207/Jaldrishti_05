/* Scenario-only inventory. Never write these examples to OSM or facility records.
 * Each food/water pack represents one person's supply for one simulated day.
 * No opening, bed count or stock information is inferred from a building type. */
(function (global) {
    'use strict';

    // Scenario assumptions only: total holding capacity, food packs, water packs.
    const profiles = {
        stocked: [120, 125, 130],
        small: [45, 50, 47],
        medium: [80, 80, 80],
        foodLow: [100, 45, 120],
        waterLow: [70, 78, 35],
        standard: [60, 72, 70]
    };
    const exercise = {
        stocked: ['MPD02','MPD05','MPD08','MPD14','MPD19','MPD21','DMJ001','DMJ004',
            'DBG003','DBG007','DBG010','DBG017','DBG019','DBG020','DBG023','DBG026'],
        small: ['MPD01','MPD03','MPD10','MPD12','MPD16','MPD18','MPD22','DMJ003',
            'DBG001','DBG006','DBG011','DBG014','DBG022','DBG030'],
        medium: ['MPD06','MPD11','MPD23','DMJ002','DBG002','DBG009','DBG012','DBG021'],
        foodLow: ['MPD07','MPD13','MPD17','DBG005','DBG013','DBG018','DBG024'],
        waterLow: ['MPD04','MPD09','MPD20','DBG004','DBG008','DBG015','DBG029'],
        standard: ['MPD15','DBG016']
    };
    const fixtures = new Map();
    for (const [profile, ids] of Object.entries(exercise)) {
        const [capacity, food, water] = profiles[profile];
        for (const id of ids) fixtures.set(id, {capacity, food, water});
    }
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

    // Keep partial records separate from the scenario assumptions.
    function assess(site, depth = null) {
        const profile = site.capacity == null && site.supplies == null && fixtures.get(site.id);
        const capacity = count((profile || site).capacity);
        const stock = profile || site.supplies;
        const food = count(stock?.food), water = count(stock?.water);
        const short = capacity != null && [food, water].some(n => n != null && n < capacity);
        const supplies = short ? 'Shortage' : capacity == null || food == null || water == null ? 'Unknown' : 'Enough';
        const flood = depth == null ? 'Unknown' : depth >= 0.1 ? 'Flooded' :
            depth >= 0.02 ? 'Shallow water' : 'No flooding';
        return { assumed: !!profile, capacity, food, water, supplies, flood, depth,
            eligible: capacity !== 0 && flood !== 'Flooded' };
    }

    function depthAt(indices, bracket) {
        if (!bracket || !indices?.length) return null;
        const {f0, f1, a} = bracket;
        let mm = 0;
        for (const i of indices) {
            if (i < 0 || i >= f0.depth.length) return null;
            mm = Math.max(mm, f0.depth[i] + a * (f1.depth[i] - f0.depth[i]));
        }
        return mm / 1000;
    }

    function inventory(camps, bracket) {
        return new Map(camps.map(site => [site.id, assess(site, depthAt(site.covered, bracket))]));
    }
    global.ShelterStatus = { assess, depthAt, inventory };
})(globalThis);
