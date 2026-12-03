"""Recording storage drivers selected only by STORAGE_DRIVER in .env."""
import os
from pathlib import Path


class LocalStorage:
    def __init__(self):
        self.root = Path(os.getenv("LOCAL_UPLOAD_DIR", "uploads/recordings")).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, recording_id):
        return self.root / f"recording-{int(recording_id)}.webm"

    def saveChunk(self, recording_id, chunk):
        path = self._path(recording_id)
        with path.open("ab") as target:
            while True:
                block = chunk.read(1024 * 1024)
                if not block:
                    break
                target.write(block)
        return str(path)

    def finalize(self, recording_id):
        path = self._path(recording_id)
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError("Recording has no uploaded data")
        return str(path)

    def getUrl(self, file_path):
        return f"/api/recordings/file/{Path(file_path).stem.removeprefix('recording-')}"

    def delete(self, file_path):
        if not file_path:
            return
        path = Path(file_path).resolve()
        if path.parent == self.root:
            path.unlink(missing_ok=True)


class S3Storage:
    """S3-compatible storage (AWS, Cloudflare R2, or Supabase Storage S3 API).

    Incoming MediaRecorder chunks are safely spooled to LOCAL_UPLOAD_DIR and
    uploaded as one object on finish; this avoids unsupported append semantics.
    """
    def __init__(self):
        try:
            import boto3
            from botocore.config import Config
        except ImportError as exc:
            raise RuntimeError("Install boto3 to use STORAGE_DRIVER=s3") from exc
        self.bucket = os.getenv("S3_BUCKET", "").strip()
        if not self.bucket:
            raise RuntimeError("S3_BUCKET is required when STORAGE_DRIVER=s3")
        self.client = boto3.client(
            "s3", endpoint_url=os.getenv("S3_ENDPOINT") or None,
            aws_access_key_id=os.getenv("S3_ACCESS_KEY") or None,
            aws_secret_access_key=os.getenv("S3_SECRET_KEY") or None,
            region_name=os.getenv("S3_REGION", "auto"),
            config=Config(signature_version="s3v4"),
        )
        self.spool = Path(os.getenv("LOCAL_UPLOAD_DIR", "uploads/recordings")).resolve()
        self.spool.mkdir(parents=True, exist_ok=True)

    def _tmp(self, recording_id):
        return self.spool / f"recording-{int(recording_id)}.webm"

    def saveChunk(self, recording_id, chunk):
        with self._tmp(recording_id).open("ab") as target:
            while True:
                block = chunk.read(1024 * 1024)
                if not block:
                    break
                target.write(block)
        return f"recordings/{int(recording_id)}.webm"

    def finalize(self, recording_id):
        path = self._tmp(recording_id)
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError("Recording has no uploaded data")
        key = f"recordings/{int(recording_id)}.webm"
        self.client.upload_file(str(path), self.bucket, key, ExtraArgs={"ContentType": "video/webm"})
        path.unlink(missing_ok=True)
        return key

    def getUrl(self, file_path):
        return self.client.generate_presigned_url(
            "get_object", Params={"Bucket": self.bucket, "Key": file_path}, ExpiresIn=900
        )

    def delete(self, file_path):
        if file_path:
            self.client.delete_object(Bucket=self.bucket, Key=file_path)
            # Also remove a possible interrupted local spool file.
            self._tmp(Path(file_path).stem).unlink(missing_ok=True)


_instances = {}
def get_storage(driver=None):
    selected = (driver or os.getenv("STORAGE_DRIVER", "local")).strip().lower()
    if selected not in {"local", "s3"}:
        raise RuntimeError("STORAGE_DRIVER must be local or s3")
    if selected not in _instances:
        _instances[selected] = LocalStorage() if selected == "local" else S3Storage()
    return _instances[selected]
