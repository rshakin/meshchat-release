#!/usr/bin/env python3
"""Restore a MeshChat backup. Stop the back end first.

    python restore_backup.py <backup folder> <database path>

The current database and secret key are renamed to `*.before-restore-<time>`, never deleted.
"""

import shutil
import sqlite3
import sys
import time
from pathlib import Path


def restore(backup: Path, db_path: Path) -> int:
    source = backup / db_path.name
    if not source.is_file():
        found = sorted(backup.glob("*.db"))
        if len(found) != 1:
            raise SystemExit(f"No database found in {backup}")
        source = found[0]
    check = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    try:
        if check.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise SystemExit("The backup database failed its integrity check; nothing was changed")
        contacts = check.execute("SELECT COUNT(*) FROM contacts").fetchone()[0]
    finally:
        check.close()

    suffix = f".before-restore-{time.strftime('%Y%m%d-%H%M%S')}"
    key = backup / "secret.key"
    targets = [db_path, Path(f"{db_path}-wal"), Path(f"{db_path}-shm")]
    if key.is_file():
        targets.append(db_path.parent / "secret.key")
    db_path.parent.mkdir(parents=True, exist_ok=True)
    for old in targets:
        if old.exists():
            old.rename(Path(f"{old}{suffix}"))
    shutil.copy2(source, db_path)
    if key.is_file():
        shutil.copy2(key, db_path.parent / "secret.key")
    return contacts


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    contacts = restore(Path(sys.argv[1]), Path(sys.argv[2]))
    print(f"Restored {contacts} contacts into {sys.argv[2]}. Start the back end again.")


if __name__ == "__main__":
    main()
