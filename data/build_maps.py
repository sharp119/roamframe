"""Optional asset rebuild. Run from a directory with the Natural Earth 10m
shapefile ZIPs and the relief sources listed in LICENSES.md.
Requires pyshp, shapely, numpy, opencv-python, contourpy. No dependencies at runtime.
"""
import gzip
import struct
import sys
from pathlib import Path

import numpy as np

out = Path(__file__).resolve().parents[1] / 'public' / 'assets'


def add_points(cell, layer, coords):
    points = np.rint(coords * 65535).clip(0, 65535).astype('<u2')
    cell.extend(struct.pack('<6H', layer, len(points), *points.min(0), *points.max(0)))
    points[1:] = np.diff(points, axis=0)
    cell.extend(points.tobytes())

def vectors():
    import shapefile
    from shapely import LineString, Polygon, clip_by_rect
    # Each feature belongs to one Web Mercator cell. 16-bit cell coordinates
    # keep fine geometry within ~20 metres without decoding floats on load.
    cells = [bytearray() for _ in range(16 + 1024)]

    def encode(cell, geometry, layer, x, y):
        if geometry.is_empty:
            return
        if hasattr(geometry, 'geoms'):
            for g in geometry.geoms:
                encode(cell, g, layer, x, y)
            return
        if geometry.geom_type not in ('Polygon', 'LineString'):
            return
        coords = geometry.exterior.coords if layer <= 2 else geometry.coords
        add_points(cell, layer, np.asarray(coords) - [x, y])

    layers = ['land', 'urban_areas', 'lakes', 'rivers_lake_centerlines', 'roads', 'admin_0_boundary_lines_land']
    for layer, name in [*enumerate(layers), (7, 'railroads')]:
        print(name, flush=True)
        reader = shapefile.Reader(f'ne_10m_{name}.zip')
        for idx, shape in enumerate(reader.iterShapes()):
            kind = layer
            if name == 'roads':
                road = reader.record(idx, fields=['type'])['type']
                if road.startswith('Ferry'):
                    continue
                if road in ['Major Highway', 'Beltway']:
                    kind = 6
            for a, b in zip(shape.parts, [*shape.parts[1:], len(shape.points)]):
                coords = np.asarray(shape.points[a:b])[:, :2].copy()
                coords[:, 0] = coords[:, 0] / 360 + .5
                coords[:, 1] = .5 - np.arcsinh(np.tan(np.deg2rad(coords[:, 1].clip(-85.05112878, 85.05112878)))) / (2*np.pi)
                for n, start, tolerance in [(32, 16, .12), (4, 0, 3.5)]:
                    if n == 4 and kind in (1, 4, 7):
                        continue
                    geom = (Polygon if layer <= 2 else LineString)(coords*n)
                    geom = geom.simplify(n*tolerance/40075, preserve_topology=False)
                    if geom.is_empty:
                        continue
                    l, t, r, d = geom.bounds
                    if max(r-l, d-t) < n*tolerance/40075:
                        continue
                    for y in range(max(0, int(t)), min(n, int(d)+1)):
                        for x in range(max(0, int(l)), min(n, int(r)+1)):
                            piece = geom if x <= l and y <= t and r <= x+1 and d <= y+1 else clip_by_rect(geom, x, y, x+1, y+1)
                            encode(cells[start+y*n+x], piece, kind, x, y)
    raw = struct.pack('<1040I', *map(len, cells)) + b''.join(cells)
    (out / 'geography.pack').write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))


if __name__ == '__main__' and 'vectors' in sys.argv:
    vectors()


def relief():
    import cv2
    # Pre-project actual shaded relief. Store a small WebP pyramid so even a
    # phone can decode just the areas in view, without allocating a world canvas.
    gray = cv2.imread('SR_HR.tif', cv2.IMREAD_GRAYSCALE)
    h, w = gray.shape
    tiles = []
    for z in range(6):
        n = 2**z
        size = n*512
        x = (np.arange(size, dtype=np.float32) + .5) * w/size - .5
        y = (.5 - np.arctan(np.sinh(np.pi*(1-2*(np.arange(size)+.5)/size)))/np.pi)*h - .5
        for i in range(n):
            grid = np.meshgrid(x, y[i*512:i*512+512].astype('f'))
            strip = cv2.remap(gray, *grid, cv2.INTER_CUBIC, borderMode=cv2.BORDER_WRAP)
            for j in range(n):
                tile = strip[:, j*512:j*512+512]
                tiles.append(cv2.imencode('.webp', tile, [cv2.IMWRITE_WEBP_QUALITY, 50])[1].tobytes())
    (out / 'relief.pack').write_bytes(struct.pack('<1365I', *map(len, tiles)) + b''.join(tiles))


if __name__ == '__main__' and 'relief' in sys.argv:
    relief()


def contours():
    import cv2
    import contourpy
    # Adjacent cells sample a shared edge. Use absolute elevations in metres.
    grid = cv2.imread('grid.tif', cv2.IMREAD_UNCHANGED)
    h, w = grid.shape
    cells = [bytearray() for _ in range(16 + 1024)]
    size = 256
    coords = np.linspace(0, 1, size+1)
    for row in range(32):
        lat = np.arctan(np.sinh(np.pi * (1 - 2*(row+coords)/32)))
        y = ((.5-lat/np.pi)*h - .5).astype('f')
        for col in range(32):
            x = ((col+coords)/32*w - .5).astype('f')
            dem = cv2.remap(grid, *np.meshgrid(x, y), cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
            if dem.max() < 100:
                continue
            generator = contourpy.contour_generator(z=dem)
            for level in [100, 250, 500, *range(1000, 9000, 500)]:
                if level > dem.max():
                    break
                for line in generator.lines(level):
                    if len(line) < 5 and not np.any((line == 0) | (line == size)):
                        continue
                    path = cv2.approxPolyDP(line.astype('f'), .23, False).reshape(-1, 2)
                    if len(path) >= 2:
                        add_points(cells[16+row*32+col], 0, path / size)
    raw = struct.pack('<1040I', *map(len, cells)) + b''.join(cells)
    (out / 'contours.pack').write_bytes(gzip.compress(raw, compresslevel=6, mtime=0))


if __name__ == '__main__' and 'contours' in sys.argv:
    contours()
