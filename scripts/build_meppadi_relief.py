"""Render-only relief, aligned to each storm grid.

Mapzen Terrain Tiles on AWS, Terrarium zoom 13 in Meppadi and 11 in the plains, north first. A signed residual
relative to local terrain accentuates small valleys without treating a DEM
from another resolution as the hydraulic bed. 128 = neutral, 255 = valley.
"""
import json

import numpy as np
from scipy.ndimage import gaussian_filter
from build_sim_terrain import OUT, sample_dem

SCALE = 6


def main(area="wayanad_meppadi"):
    name = area.removeprefix("wayanad_")
    grid = json.loads((OUT / f"{area}_terrain.json").read_text())
    elevation = sample_dem(grid["bounds"], grid["nx"] * SCALE, grid["ny"] * SCALE, 13 if name == "meppadi" else 11)
    local = gaussian_filter(elevation, 0.75)
    residual = gaussian_filter(local, 3.5) - local
    rms = np.sqrt(gaussian_filter(residual ** 2, 5) + 1.5 ** 2)
    relief = np.rint(128 + 127 * np.tanh(residual / rms))
    (OUT / f"{name}_relief.bin").write_bytes(relief.astype("uint8").tobytes())


if __name__ == "__main__":
    import sys
    for area in sys.argv[1:] or ["wayanad_meppadi"]:
        main(area)
