"""Daily deletion of recordings older than RECORDING_RETENTION_DAYS."""
import os
import threading
import time
from services.storage_service import get_storage


def cleanup_once(get_db):
    days = max(1, int(os.getenv("RECORDING_RETENTION_DAYS", "30")))
    con = get_db()
    try:
        rows = con.execute(
            "SELECT id,file_path,storage_driver FROM recordings WHERE created_at < NOW() - (%s * INTERVAL '1 day')",
            (days,),
        ).fetchall()
        for row in rows:
            try:
                if row.get("file_path"):
                    get_storage(row.get("storage_driver") or "local").delete(row["file_path"])
                con.execute("DELETE FROM recordings WHERE id=%s", (row["id"],))
            except Exception:
                # Keep the DB row if object deletion fails; a later run retries.
                continue
        con.commit()
    finally:
        con.close()


def run_cleanup_daily(get_db):
    def worker():
        while True:
            try:
                cleanup_once(get_db)
            except Exception:
                # The next daily pass retries; cleanup must never stop the LMS.
                pass
            time.sleep(86400)
    thread = threading.Thread(target=worker, name="recording-retention-cleanup", daemon=True)
    thread.start()
    return thread
