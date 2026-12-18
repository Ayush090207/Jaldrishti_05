# 🌊 Jal Drishti: AI-Driven Flood Intelligence & Mission Control

**Jal Drishti** (Water Vision) is a state-of-the-art Mission Control Dashboard engineered for high-fidelity flood simulation, real-time risk assessment, and tactical resource deployment. Designed for disaster management professionals, it translates complex hydrological data into actionable field intelligence.

---

## 🚀 Advanced Intelligence Features

### 1. 🧠 Flood Risk Intelligence (AI Analysis)
Move beyond simple monitoring. Our AI engine performs real-time terrain analysis to predict flood impact zones based on multi-criteria modeling:
- **Terrain Stability Analysis**: Real-time evaluation of elevation, slope, and land-use saturation.
- **Dynamic Risk Gridding**: Visualizes danger zones from 'Low' to 'Extreme' based on rainfall intensity.
- **Automated Reporting**: Generates deep-scan tactical summaries with a single click.

### 2. 🗺️ Intelligent Population Heatmap
Our predictive population modeling isn't just a random cluster. It uses **Geographic Building Analysis** to:
- Focus density on **actual building centers** and residential hubs.
- Automatically **avoid riverbeds, floodplains, and unpopulated plains**.
- Link population vulnerability directly to current simulation risk levels.

### Meppadi valley replay

Choose **Valley replay** in the player to follow the first simulated slope failure down the
Punnapuzha. The dot marks the modeled depth and speed readout. Pause or scrub to inspect
the surge. Escape restores the dashboard, camera and storm clock. The standard player
covers the full 24 hours, including the second release.

The storm is synthetic. Meppadi uses the existing 100 m solver with additional snapshots
during the surges. The natural water layer uses local relief from
[Mapzen Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/) for shoreline
detail. To rebuild that display asset after rebuilding the terrain, run
`python scripts/build_meppadi_relief.py`. The asset is included in the dashboard.

### 3. Shelter route simulation
For Meppadi, choose **Find shelter**, then tap an outdoor location or select a sample starting point.
A dashed line shows the estimated walk to a reachable street within 200 m.
The planner waits for all 24 hours of simulated conditions and shows one walking route at a time.
Change the storm clock to check a different departure. **Dashboard** or Escape restores the previous view.
In Darbhanga and Dhemaji choose **Find route** for the town street network. The wider districts
have flood simulations only. Mapped hospitals and educational sites are unverified destinations.
Each start shows up to three reachable sites. Pick a ranked option to see its route on the map.
Flood and access checks may leave fewer than two options. One day of food and water at total
holding capacity ranks ahead of unknown supplies, followed by shortages. Within each group,
shorter walking distances rank first in 100 m bands. Larger capacity breaks ties within a band,
followed by exact walking distance. The displayed capacity and pack counts for the current sites
are fixed, unverified scenario assumptions from `dashboard/js/shelter-status.js`. They do not
confirm shelter availability. Each food or water pack covers one person for one simulated day.
Candidate sites use a 35 m limit, except Dhemaji Civil Hospital, which shows a 71 m unmapped gap explicitly. The flood cells are
about 320 m wide in Darbhanga and 400 m in Dhemaji. They cannot resolve individual streets.
**Flood replay** follows the embankment or tributary and nearby cells selected from this storm.
All three areas use the deepest local rise above the initial water level and strong currents for grid risk. The grid also reports the mean depth and total volume.
Darbhanga also checks river rise.

For either town, use its single Overpass export as described in the network builder, e.g.
`python scripts/build_meppadi_network.py dhemaji dhemaji-osm.json`. Rebuild both visual relief
layers with `python scripts/build_meppadi_relief.py darbhanga dhemaji`. Run `node --test tests/*.test.js`.

The Meppadi graph follows streets from [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
under ODbL 1.0. It excludes mapped water crossings, including bridges. Documented former relief camps are distinguished from unverified hospitals, halls and schools. The Facilities tab shows mapped sites and their street approaches.
Use this for scenario exploration only. The 100 m model can miss local flooding, and the app cannot
confirm current road access, shelter openings, gates or capacity.

The generated network ships with the dashboard. To refresh it, review the site records and run
the two Overpass queries in [the build script](scripts/build_meppadi_network.py). With Shapely 2
installed, run `python scripts/build_meppadi_network.py streets.json buildings.json` from the project
root. Review the generated graph and facility changes together. Run
`node --test tests/meppadi-routing.test.js` to check the graph and routing rules.

### 4. 🎯 Linked Resource Optimization
A MISSION-LINKED heuristic engine for resource distribution:
- **Prioritized Allocation**: Distributes limited resources (Boats, Ambulances, Personnel) with 80% bias towards 'Extreme' danger zones.
- **Simulation Interlock**: Optimization only runs when active risk is detected (Rainfall > 0mm).
- **Control & Abort**: Real-time management with a dedicated "Stop Optimization" interrupt.

---

## 🛠️ Technology Ecosystem

- The browser uses vanilla JavaScript and Dijkstra's algorithm for route planning.
- **Mapping**: **MapLibre GL JS** with AWS Terrarium 3D terrain rendering.
- **Visuals**: **Chart.js** for precinct forecasting; CSS3 Glassmorphism for a premium HUD feel.
- **Deployment**: Deployment-ready architecture for local hosting, static distribution, or edge deployment.

---

## 📂 Project Structure

```bash
jaldrishti/
│
├── dashboard/                          # 🖥️  Mission Control Frontend
│   ├── index.html                      # Main dashboard (map, controls, charts)
│   ├── methodology.html                # Interactive methodology documentation
│   ├── drone-intelligence.html         # Drone/aerial intelligence page
│   ├── user-guide.html                 # Operator's user guide
│   ├── js/
│   │   ├── enhanced.js                 # ⭐ Core intelligence engine (4700 LOC)
│   │   └── future-expansion.js         # Drone page logic
│   ├── css/
│   │   ├── styles.css                  # HUD/Glassmorphism styling
│   │   └── future-expansion.css        # Drone page styling
│   ├── assets/graphs/                  # Static chart images
│   └── data/                           # 📊 Spatial & Hydrological Data
│       ├── raw/
│       │   ├── boundaries/             # Village boundary GeoJSON (3 files)
│       │   ├── buildings/              # Building footprints GeoJSON (3 files)
│       │   └── infrastructure/         # Safe havens & rescue centers
│       └── processed/
│           ├── risk_zones_sample.geojson
│           ├── population_clusters.json
│           └── elevation_profile.json
│
├── src/                                # 🐍 Backend Intelligence Core
│   ├── config.py                       # Central configuration
│   ├── flood_model.py                  # Multi-criteria flood simulation
│   ├── terrain_analyzer.py             # DEM processing & terrain classification
│   ├── resource_allocator.py           # Heuristic resource distribution
│   ├── rescue_path.py                  # Pathfinding algorithms
│   ├── data_ingestion.py               # GeoJSON/CSV ETL pipeline
│   ├── api_server.py                   # FastAPI REST API
│   └── utils.py                        # Shared utility functions
│
├── tests/                              # 🧪 Test Suite
│   ├── conftest.py                     # Pytest fixtures
│   ├── test_flood_model.py
│   ├── test_terrain_analyzer.py
│   ├── test_resource_allocator.py
│   └── test_rescue_path.py
│
├── scripts/                            # 🔧 Data Processing Scripts
│   ├── preprocess_dem.py               # DEM terrain preprocessing
│   ├── generate_risk_zones.py          # Risk zone GeoJSON generator
│   └── export_report.py               # Tactical report exporter
│
├── config/                             # ⚙️  Configuration
│   ├── default.yaml                    # Default app settings
│   └── villages.yaml                   # Village terrain definitions
│
├── docs/                               # 📄 Documentation
│   ├── API_REFERENCE.md
│   ├── ARCHITECTURE.md
│   └── DEPLOYMENT_GUIDE.md
│
├── notebooks/                          # 📓 Jupyter Notebooks
│   └── README.md
│
├── requirements.txt                    # Python dependencies
├── package.json                        # NPM scripts
├── setup.py                            # Python package setup
├── Makefile                            # Dev/test/lint shortcuts
├── .env.example                        # Environment template
├── technical_documentation.md          # Algorithm deep-dive
├── CONTRIBUTING.md
├── CHANGELOG.md
├── LICENSE                             # MIT
└── README.md
```

---

## ⚡ Quick Start

1. **Local Development**:
   ```bash
   python3 -m http.server 8001
   ```
   Navigate to `http://localhost:8001/dashboard`.

2. **Production Deployment**:
   Deploy the `dashboard/` directory to any standard web server or static hosting environment.

---

## 📍 Coverage Areas
- **Meppadi (Kerala)**: High-altitude terrain stabilization.
- **Darbhanga (Bihar)**: Riverine flood basin management.
- **Dhemaji (Assam)**: Extreme precipitation response planning.

---

*Developed as a professional disaster management solution for Jal Drishti.*
