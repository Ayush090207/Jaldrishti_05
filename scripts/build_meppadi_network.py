"""Build the Meppadi walking network from two Overpass JSON exports (Shapely 2).
Run from the project root with paths to the two files in the order below.
Data © OpenStreetMap contributors, ODbL 1.0. https://www.openstreetmap.org/copyright

[out:json][timeout:90][bbox:11.447,76.059,11.63,76.206];(
way[highway];way[waterway];way[natural=water];way[landuse=reservoir];way[barrier];way[building~"school|college|hospital|public|civic|church|community_centre|university|government|temple|mosque"];
nwr[amenity~"school|college|university|hospital|clinic|community_centre|social_facility|townhall|shelter|place_of_worship|public_building|fire_station|police|kindergarten|library|doctors"];
nwr[office~"ngo|association|charity|government"];nwr[emergency];nwr[social_facility];nwr[evacuation_center];node[entrance];node[barrier];node[ford];node[place];rel[natural=water];);(._;>;);out body qt;

[out:json][timeout:55][bbox:11.45,76.064,11.625,76.201];(way[building];way[landuse=basin];way[natural=wetland];nwr[healthcare];nwr[amenity=events_venue];nwr[amenity=conference_centre];nwr[name~"NGO|Sneh|Relief|Centre|Center|Orphanage|Sangh|Red Cross|Volunteer|Vayanashala|Charitable|Shelter|Care Home|Trust|Rescue|Foundation|Welfare|Hall|Ashram",i];);(._;>;);out body qt;
"""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

from shapely import STRtree, build_area
from shapely.affinity import affine_transform
from shapely.geometry import LineString, Point, Polygon, shape, box
from shapely.ops import nearest_points, unary_union

DATA = Path("dashboard/data")
AREA = "wayanad_meppadi"
# Historical relief use only. These records do not establish current openings.
KERALA = "https://lsgd.kerala.gov.in/en/latest_news/kudumbashree-offers-helping-hands-during-the-wayanad-landslides/"
PDNA = "https://sdma.kerala.gov.in/wp-content/uploads/2025/10/Meppadi-Landslide-PDNA_final_new1-2_compressed-compressed.pdf#page=181"
POLY = "https://www.onmanorama.com/news/kerala/2026/07/08/kalladi-landslip-evacuation-relief-camp.html"
# OSM object, display name, function, evidence. Other services are for the
# facility inventory. Only the evidence-backed sites are former camps.
SITES = [
    ("way/763029796", "Meppadi Community Health Centre", "hospital", None),
    ("way/839911667", "Government Higher Secondary School, Meppadi", "shelter", KERALA),
    ("way/839912278", "Government Lower Primary School, Meppadi", "shelter", PDNA),
    ("way/839475628", "Government UP School, Kottanad", "shelter", KERALA),
    ("way/839714418", "Government High School, Thrikkaipatta", "shelter", KERALA),
    ("way/1347587326", "Government Polytechnic College, Meppadi", "shelter", POLY),
    ("way/839881923", "St. Joseph’s UP School, Meppadi", "shelter", KERALA),
    ("way/839882452", "St. Joseph’s Girls High School, Meppadi", "shelter", KERALA),
    ("way/839882734", "Mount Tabor English School, Meppadi", "shelter", PDNA),
    ("node/8998387389", "Family Health Centre, Vazhavatta", "hospital", None),
    ("node/8667688917", "Dr A.P.J. Abdul Kalam Community Hall", "community_centre", None),
    ("node/8667836317", "E.M.S. Memorial Town Hall", "community_centre", None),
    ("way/804180238", "St. Joseph’s Parish Hall", "community_centre", None),
    ("way/839884005", "WMO English Medium School", "school", None),
    ("node/8678417918", "Love Shore Special School", "school", None),
    ("way/839481204", "Government UP School, Erumakkoly", "school", None),
    ("way/839885501", "Government LP School, Chulikka", "school", None),
    ("node/9364765189", "Moopanad LC Church Hall", "community_centre", None),
    ("way/997186752", "Government Lower Primary School, Mundakai", "school", None),
    ("way/839598743", "Government Vocational Higher Secondary School, Vellarmala", "school", None),
    ("way/839474166", "Apjsa Lower Primary School, Kottapadi", "school", None),
    ("way/1015068296", "Ayurvalley Ayurvedic Hospital, Meppady", "hospital", None),
    ("way/839607214", "S Lakshmi V Nikethan, Thrikkaippetta", "school", None),
]
STREETS = {"primary", "secondary", "tertiary", "residential", "living_street",
           "unclassified", "service", "footway", "pedestrian", "steps", "path"}
# Local metre coordinates for small offsets and distance tests in this panchayat.
MX, MY = 109080, 110620


def metres(lon, lat):
    return ((lon - 76) * MX, (lat - 11) * MY)


def lnglat(x, y):
    return [round(76 + x / MX, 7), round(11 + y / MY, 7)]


def load_exports(paths):
    objects = {}
    dates = []
    for path in paths:
        doc = json.loads(Path(path).read_text(encoding="utf-8"))
        if doc.get("remark"):
            raise ValueError(doc["remark"])
        dates.append(doc["osm3s"]["timestamp_osm_base"])
        for obj in doc["elements"]:
            objects[f"{obj['type']}/{obj['id']}"] = obj
    return objects, min(dates)


def walkable(tags):
    if tags.get("highway") not in STREETS or tags.get("area") == "yes":
        return False
    if any(tags.get(key, "no") != "no" for key in ("bridge", "ford", "tunnel", "construction")):
        return False
    if tags.get("foot", tags.get("access", "yes")) not in {"yes", "designated", "permissive"}:
        return False
    return tags.get("service") != "driveway" and "oneway:foot" not in tags


def obstacles(objects, nodes, boundary):
    # Disallow all water crossings, including bridges and culverted streams.
    # Buffers account for line-only mapping, not surveyed channel widths.
    areas = []
    for obj in objects.values():
        tags = obj.get("tags", {})
        water = tags.get("natural") in {"water", "wetland"} or tags.get("landuse") in {"reservoir", "basin"}
        if obj["type"] == "relation" and water:
            pieces = [LineString([nodes[n] for n in objects[f"way/{m['ref']}"]["nodes"]])
                      for m in obj["members"] if m["type"] == "way" and m["role"] != "inner"]
            areas.append(build_area(unary_union(pieces)).buffer(4))
        elif obj["type"] == "node":
            if "barrier" in tags or "ford" in tags or tags.get("access") in {"no", "private"}:
                areas.append(Point(nodes[obj["id"]]).buffer(1.5))
        elif obj["type"] == "way":
            coords = [nodes[n] for n in obj["nodes"]]
            if water or tags.get("waterway") == "riverbank":
                if len(coords) > 3 and coords[0] == coords[-1]:
                    areas.append(Polygon(coords).buffer(4))
                else:
                    areas.append(LineString(coords).buffer(4))
            elif "waterway" in tags:
                radius = 12 if tags["waterway"] == "river" else 3
                areas.append(LineString(coords).buffer(radius, quad_segs=2))
            elif "barrier" in tags:
                areas.append(LineString(coords).buffer(1))
            elif "building" in tags and len(coords) > 3 and coords[0] == coords[-1]:
                areas.append(Polygon(coords).buffer(0))
    return [a for a in areas if not a.is_empty and a.intersects(boundary)]


def segments(objects, nodes, boundary, blocked):
    edges = []
    for way in objects.values():
        tags = way.get("tags", {})
        if way["type"] != "way" or not walkable(tags):
            continue
        for a, b in zip(way["nodes"], way["nodes"][1:]):
            line = LineString([nodes[a], nodes[b]])
            if not line.length or not boundary.covers(line):
                continue
            if blocked.query(line, predicate="intersects").size:
                continue
            edges.append((a, b, way, line))
    return edges


def facilities(objects, nodes, roads, blocked, boundary):
    tree = STRtree([edge[3] for edge in roads])
    buildings = {Polygon([nodes[n] for n in o["nodes"]]).buffer(0) for o in objects.values()
                 if o["type"] == "way" and "building" in o.get("tags", {})
                 and len(o["nodes"]) > 3 and o["nodes"][0] == o["nodes"][-1]}
    points = defaultdict(list)
    records = []
    for number, (key, name, kind, source) in enumerate(SITES, 1):
        obj = objects[key]
        site = Point(nodes[obj["id"]]) if obj["type"] == "node" else Polygon([nodes[n] for n in obj["nodes"]])
        if not site.is_valid or not boundary.covers(site):
            raise ValueError(f"Recheck {key} before refreshing the site inventory")
        if obj["type"] == "node":
            # Measure the street gap to the footprint containing the POI.
            footprints = [blocked.geometries[i] for i in blocked.query(site, predicate="within")
                          if blocked.geometries[i] in buildings]
            if footprints:
                site = min(footprints, key=lambda p: p.area)
        location = Point(nodes[obj["id"]]) if obj["type"] == "node" else site.centroid if site.contains(site.centroid) else site.representative_point()
        prefix = {"darbhanga": "DBG", "dhemaji": "DMJ"}.get(AREA, "MPD")
        site_id = f"{prefix}{number:03}" if AREA in TOWNS else f"MPD{number:02}"
        props = dict(id=site_id, name=name, village_id=AREA, type=kind, osm=key,
                     status="unconfirmed", capacity=None, access=None)
        if source:
            props["past_camp_source"] = source
        else:
            props["candidate"] = True
        w, s, e, n = site.bounds
        props["campus_bounds"] = [lnglat(w, s), lnglat(e, n)]
        footprint = site.buffer(0) if obj["type"] == "way" else site
        # Record the closest street frontage, never extend a route across
        # unmapped land. A point on the frontage is not a confirmed gate.
        # Civil Hospital has a mapped footprint but no mapped driveway.
        # Only suggest the public-road endpoint and flag the missing link.
        limit = 75 if key == "node/7150745466" and footprint in buildings else 35
        choices = sorted(tree.query(site.buffer(limit)), key=lambda i: (roads[i][3].distance(site), i))
        for idx in choices:
            _, _, way, line = roads[idx]
            road_point, edge_point = nearest_points(line, site)
            gap = road_point.distance(edge_point)
            if gap > limit:
                break
            if gap:
                hits = blocked.query(LineString([road_point, edge_point]), predicate="intersects")
                # Touching the destination wall is expected. Never ignore
                # an intervening building, stream or boundary fence.
                if any(footprint not in buildings or not blocked.geometries[i].equals(footprint) for i in hits):
                    continue
            if gap > 35:
                props["unmapped_entrance"] = True
            props["access"] = dict(way=way["id"], coordinates=lnglat(road_point.x, road_point.y),
                                   gap_m=round(gap, 1), frontage=lnglat(edge_point.x, edge_point.y))
            points[idx].append((line.project(road_point), site_id))
            break
        records.append(dict(type="Feature", properties=props,
                            geometry=dict(type="Point", coordinates=lnglat(location.x, location.y))))
    return records, points


def network(roads, frontages):
    coords, sections, indices, stops = [], [], {}, {}
    # Only shared OSM node IDs form junctions. Do not join nearby parallel streets.
    def vertex(key, point):
        if key not in indices:
            indices[key] = len(coords)
            coords.append(lnglat(*point))
        return indices[key]

    for idx, (a, b, way, line) in enumerate(roads):
        tags = way["tags"]
        start = vertex(a, line.coords[0])
        if not sections or sections[-1]["id"] != way["id"] or sections[-1]["nodes"][-1] != start:
            sections.append(dict(id=way["id"], kind=tags["highway"],
                                 name=tags.get("name:en", tags.get("name", "")), nodes=[start]))
        path = sections[-1]["nodes"]
        count = math.ceil(line.length / 20)
        offsets = {line.length * j / count for j in range(1, count)}
        offsets.update(distance for distance, _ in frontages[idx])
        for offset in sorted(offsets | {line.length}):
            point = line.interpolate(offset)
            if offset < 0.02:
                end = start
            elif line.length - offset < 0.02:
                end = vertex(b, line.coords[-1])
            else:
                end = vertex((idx, offset), (point.x, point.y))
            if path[-1] != end:
                path.append(end)
            for distance, site_id in frontages[idx]:
                if distance == offset:
                    stops[site_id] = end
    return coords, sections, stops


# Town extracts use this single Overpass query (bbox order south,west,north,east):
# [out:json][timeout:90][bbox:S,W,N,E];(way[highway];way[building];way[barrier];
# way[waterway];nwr[natural~"water|wetland"];
# nwr[amenity~"school|college|university|hospital|community_centre|shelter"];
# nwr[social_facility];way[landuse~"reservoir|basin"];);(._;>>;);out body;
# Run python scripts/build_meppadi_network.py darbhanga darbhanga-osm.json
TOWNS = {"darbhanga": (85.87, 26.118, 85.93, 26.18),
         "dhemaji": (94.51, 27.445, 94.625, 27.535)}


def town_sites(objects, nodes, boundary):
    for key, obj in objects.items():
        tags = obj.get("tags", {})
        kind = "ngo" if tags.get("office") in {"ngo", "charity"} else tags.get("amenity") or tags.get("building")
        name = tags.get("name:en") or tags.get("name")
        if not name or kind not in {"school", "college", "university", "hospital", "community_centre", "ngo", "townhall", "social_facility"}:
            continue
        if tags.get("access") in {"no", "private"}:
            continue
        if obj["type"] == "node":
            site = Point(nodes[obj["id"]])
        elif obj["type"] == "way" and obj["nodes"][0] == obj["nodes"][-1]:
            site = Polygon([nodes[n] for n in obj["nodes"]])
        else:
            continue
        if site.is_valid and boundary.covers(site):
            yield key, name, kind, None


def main(paths):
    global AREA, MX, MY, SITES
    if paths[0] in TOWNS:
        AREA, paths = paths[0], paths[1:]
        w, s, e, n = TOWNS[AREA]
        MX, MY = 111320 * math.cos(math.radians((s+n)/2)), 110800
    objects, timestamp = load_exports(paths)
    nodes = {e["id"]: metres(e["lon"], e["lat"]) for e in objects.values() if e["type"] == "node"}
    boundary_file = DATA / f"raw/boundaries/{AREA}_boundary.geojson"
    polygon = shape(json.loads(boundary_file.read_text(encoding="utf-8"))["features"][0]["geometry"])
    boundary = affine_transform(polygon, [MX, 0, 0, MY, -76 * MX, -11 * MY])
    if AREA in TOWNS:
        boundary = boundary.intersection(box(*metres(w, s), *metres(e, n)))
        SITES = list(town_sites(objects, nodes, boundary))
    areas = obstacles(objects, nodes, boundary)
    blocked = STRtree(areas)
    roads = segments(objects, nodes, boundary, blocked)
    records, frontages = facilities(objects, nodes, roads, blocked, boundary)
    coords, sections, stops = network(roads, frontages)
    # Off-street approaches may start far from a road. Include the whole
    # panchayat, its perimeter, and restricted ways in the obstacle index.
    for polygon in getattr(boundary, "geoms", [boundary]):
        for ring in [polygon.exterior, *polygon.interiors]:
            coords_ring = list(ring.coords)
            if AREA in TOWNS:
                # A buffered closed ring has an interior hole. The client
                # stores exterior rings only, so encode each side separately.
                areas.extend(LineString([a, b]).buffer(0.5) for a, b in zip(coords_ring, coords_ring[1:]))
                continue
            areas.extend(LineString(coords_ring[i:i + 25]).buffer(0.5)
                         for i in range(0, len(coords_ring) - 1, 24))
    for obj in objects.values():
        tags = obj.get("tags", {})
        if obj["type"] != "way" or tags.get("foot", tags.get("access")) not in {"no", "private"}:
            continue
        line = LineString([nodes[i] for i in obj["nodes"]])
        if line.intersects(boundary):
            areas.append(Polygon(line).buffer(0) if line.is_ring else line.buffer(1))
    rings = []
    for area in areas:
        for poly in getattr(area, "geoms", [area]):
            if not poly.is_empty:
                expanded = poly.buffer(0.6, quad_segs=1).simplify(0.45)
                rings.append([lnglat(x, y) for x, y in expanded.exterior.coords])
    result = dict(area=AREA, source="© OpenStreetMap contributors, ODbL 1.0",
                  license="https://www.openstreetmap.org/copyright", snapshot=timestamp,
                  nodes=coords, streets=sections, stops=stops, barriers=rings, barrierCoverage="full")
    if AREA in TOWNS:
        result["bounds"] = TOWNS[AREA]
        records = [r for r in records if r["properties"]["access"]]
    output = DATA / "routing" / (AREA.removeprefix("wayanad_") + ".json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    havens = DATA / "raw/infrastructure/safe_havens.geojson"
    existing = json.loads(havens.read_text(encoding="utf-8"))
    other = [f for f in existing["features"] if f["properties"]["village_id"] != AREA]
    # Keep the existing compact GeoJSON layout.
    rows = []
    for feature in records + other:
        props = json.dumps(feature["properties"], ensure_ascii=False)
        xy = json.dumps(feature["geometry"]["coordinates"])
        rows.append('    {\n      "type": "Feature",\n      "properties": { ' + props[1:-1]
                    + ' },\n      "geometry": { "type": "Point", "coordinates": ' + xy + ' }\n    }')
    havens.write_text('{\n  "type": "FeatureCollection",\n  "name": "safe_havens",\n  "features": [\n'
                      + ",\n".join(rows) + '\n  ]\n}\n', encoding="utf-8")
    print(f"{len(coords)} nodes, {len(sections)} street sections, {len(stops)} mapped approaches")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Provide both Overpass JSON exports. See the queries at the top of this file.")
    main(sys.argv[1:])
