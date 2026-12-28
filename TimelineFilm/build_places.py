"""Build the offline place list from a local GeoNames cities5000.zip."""
import csv
from pathlib import Path
import sys
from zipfile import ZipFile

def build(source):
    target = Path(__file__).with_name("cities.csv")
    with ZipFile(source) as archive, target.open("w", encoding="utf8", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["name", "latitude", "longitude", "rank"])
        for line in archive.open("cities5000.txt"):
            row = line.decode("utf8").split("\t")
            if row[7] in ("PPLX", "PPLH", "PPLQ") or abs(float(row[4])) > 85.05:
                continue
            population = int(row[14] or 0)
            rank = 1 if population >= 1000000 or row[7] == "PPLC" else 2 if population >= 150000 else 3 if population >= 30000 else 4
            writer.writerow([row[2] or row[1], row[4], row[5], rank])

if __name__ == "__main__":
    build(sys.argv[1])
