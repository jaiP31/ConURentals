"""Simple JSON persistence. No SQL database is needed for this project."""
import json
import os
from pathlib import Path
from threading import RLock

# A single Flask process shares this lock. Hold it across read/check/write.
lock = RLock()


def read_json(folder, filename):
    """Read a JSON list. Do not silently overwrite damaged data."""
    with lock:
        with (Path(folder) / filename).open(encoding="utf-8") as file:
            return json.load(file)


def write_json(folder, filename, records):
    """Write to a temporary file first, then replace the original atomically."""
    with lock:
        path = Path(folder) / filename
        temporary = path.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as file:
            json.dump(records, file, indent=2, ensure_ascii=False)
            file.write("\n")
        os.replace(temporary, path)


def initialize(folder):
    """Create empty private data files only if they do not already exist."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    with lock:
        for filename in ("users.json", "bookings.json"):
            if not (folder / filename).exists():
                write_json(folder, filename, [])
