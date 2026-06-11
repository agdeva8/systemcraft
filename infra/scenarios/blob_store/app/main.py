import hashlib
import logging
import os
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError
from fastapi import FastAPI, HTTPException, Query, UploadFile, File
from fastapi.responses import PlainTextResponse, StreamingResponse

import db
import metrics as m

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

LOG_BUFFER = deque(maxlen=500)


class BufferHandler(logging.Handler):
    def emit(self, record):
        LOG_BUFFER.append({
            "ts": record.created,
            "t": self.format(record),
            "level": record.levelname,
        })


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("blob_store")
log.setLevel(logging.DEBUG)

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

UPLOAD_MODE = os.getenv("UPLOAD_MODE", "direct")  # "direct", "presigned", "cdn"
S3_ENDPOINT = os.getenv("S3_ENDPOINT", "http://localhost:4566")
S3_BUCKET = os.getenv("S3_BUCKET", "blobs")
S3_REGION = os.getenv("S3_REGION", "us-east-1")
PRESIGNED_URL_EXPIRY = int(os.getenv("PRESIGNED_URL_EXPIRY", "3600"))
CDN_BASE_URL = os.getenv("CDN_BASE_URL", "")
CDN_CACHE_TTL = int(os.getenv("CDN_CACHE_TTL", "300"))
MAX_UPLOAD_SIZE_MB = int(os.getenv("MAX_UPLOAD_SIZE_MB", "50"))
MEMORY_OOM_THRESHOLD_MB = int(os.getenv("MEMORY_OOM_THRESHOLD_MB", "200"))
SIMULATE_UPLOAD_DELAY_MS = int(os.getenv("SIMULATE_UPLOAD_DELAY_MS", "0"))

# ---------------------------------------------------------------------------
# S3 client
# ---------------------------------------------------------------------------

s3_client = None


def get_s3():
    global s3_client
    if s3_client is None:
        s3_client = boto3.client(
            "s3",
            endpoint_url=S3_ENDPOINT,
            region_name=S3_REGION,
            aws_access_key_id="test",
            aws_secret_access_key="test",
            config=Config(signature_version="s3v4"),
        )
    return s3_client


def ensure_bucket():
    """Create the S3 bucket if it doesn't exist (idempotent)."""
    s3 = get_s3()
    try:
        s3.head_bucket(Bucket=S3_BUCKET)
        log.info("S3 bucket '%s' exists", S3_BUCKET)
    except ClientError as e:
        code = e.response["Error"]["Code"]
        if code in ("404", "NoSuchBucket"):
            s3.create_bucket(Bucket=S3_BUCKET)
            log.info("Created S3 bucket '%s'", S3_BUCKET)
        else:
            raise


# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== Blob Store starting (mode=%s) ===", UPLOAD_MODE)
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", db.DB_POOL_SIZE, db.DATABASE_URL.split("@")[-1])
    log.info("  S3_ENDPOINT=%s  BUCKET=%s", S3_ENDPOINT, S3_BUCKET)

    import asyncio
    loop = asyncio.get_running_loop()

    # Start DB pool init in background — do NOT block startup
    db_init_task = loop.run_in_executor(None, db.init_pool)

    # Start S3 warmup in background (non-blocking)
    async def _warmup_s3():
        for attempt in range(30):
            try:
                ensure_bucket()
                log.info("S3 bucket '%s' ready", S3_BUCKET)
                return
            except Exception as e:
                log.info("Waiting for S3 (LocalStack)... attempt %d/30: %s", attempt + 1, e)
                await asyncio.sleep(1)
        log.warning("S3 bucket warmup failed after 30 attempts")

    s3_task = asyncio.create_task(_warmup_s3())

    log.info("=== Ready to serve ===")
    yield

    # Cleanup
    log.info("Shutting down — closing pool")
    s3_task.cancel()
    try:
        await db_init_task
    except Exception:
        pass
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/health")
def health():
    if db.pool is None:
        return {
            "status": "starting",
            "upload_mode": UPLOAD_MODE,
            "pool_used": 0,
            "pool_size": db.DB_POOL_SIZE,
        }
    pool_stats = db.get_pool_stats()
    mem_mb = m.get_memory_usage_mb()
    resp = {
        "status": "ok",
        "upload_mode": UPLOAD_MODE,
        "pool_size": db.DB_POOL_SIZE,
        "pool_used": pool_stats["used"],
        "mem_usage_mb": round(mem_mb, 1),
        "oom_risk": mem_mb > MEMORY_OOM_THRESHOLD_MB,
        "uploads": m.upload_count,
        "uploads_bytes": m.upload_bytes_total,
        "downloads": m.download_count,
        "downloads_bytes": m.download_bytes_total,
    }
    if UPLOAD_MODE in ("presigned", "cdn"):
        resp["presigned_urls_generated"] = m.presigned_url_count
    if UPLOAD_MODE == "cdn":
        resp["cdn_cache_hits"] = m.cdn_cache_hits
        resp["cdn_cache_misses"] = m.cdn_cache_misses
        resp["cdn_hit_ratio"] = round(m.cdn_hit_ratio() * 100, 1)
    return resp


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    pool_stats = db.get_pool_stats()
    db_waiting = db.get_waiting_count()
    mem_mb = m.get_memory_usage_mb()

    lines = [
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"http_request_latency_seconds {m.avg_latency():.4f}",
        f"db_pool_connections_used {pool_stats['used']}",
        f"db_pool_size {db.DB_POOL_SIZE}",
        f"db_connections_active {pool_stats['used']}",
        f"db_connections_waiting {db_waiting}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
        f"process_memory_usage_mb {mem_mb:.2f}",
        f"upload_count_total {m.upload_count}",
        f"upload_bytes_total {m.upload_bytes_total}",
        f"download_count_total {m.download_count}",
        f"download_bytes_total {m.download_bytes_total}",
        f"presigned_url_count_total {m.presigned_url_count}",
        f"direct_upload_count_total {m.direct_upload_count}",
        f"memory_oom_threshold_mb {MEMORY_OOM_THRESHOLD_MB}",
    ]

    if UPLOAD_MODE == "cdn":
        lines.extend([
            f"cdn_cache_hits_total {m.cdn_cache_hits}",
            f"cdn_cache_misses_total {m.cdn_cache_misses}",
            f"cdn_hit_ratio {m.cdn_hit_ratio():.4f}",
        ])

    return "\n".join(lines) + "\n"


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


# ---------------------------------------------------------------------------
# Upload — direct mode: app receives bytes, buffers in memory, uploads to S3
# ---------------------------------------------------------------------------


@app.post("/upload")
async def upload_direct(file: UploadFile = File(...)):
    """Direct upload: app buffers entire file in memory → uploads to S3 → saves metadata to Postgres.

    In direct mode (state0_baseline), large concurrent uploads cause OOM risk because
    each request holds the full file bytes in memory until the S3 PUT completes.
    """
    t0 = time.time()
    try:
        if UPLOAD_MODE != "direct":
            raise HTTPException(
                status_code=400,
                detail=f"Direct upload not supported in {UPLOAD_MODE} mode. Use /generate-upload-url instead.",
            )

        # Read entire file into memory — THIS IS THE FAILURE MODE
        contents = await file.read()
        size = len(contents)

        if size > MAX_UPLOAD_SIZE_MB * 1024 * 1024:
            m.record_request(time.time() - t0, error=True)
            raise HTTPException(status_code=413, detail=f"File exceeds {MAX_UPLOAD_SIZE_MB}MB limit")

        filename = file.filename or f"upload-{uuid.uuid4().hex[:8]}"
        content_type = file.content_type or "application/octet-stream"

        # Generate a unique S3 key
        key = f"{uuid.uuid4().hex}/{filename}"

        # Simulate processing delay (for demonstrating pool exhaustion)
        if SIMULATE_UPLOAD_DELAY_MS > 0:
            time.sleep(SIMULATE_UPLOAD_DELAY_MS / 1000.0)

        # Upload to S3
        s3 = get_s3()
        s3.put_object(
            Bucket=S3_BUCKET,
            Key=key,
            Body=contents,
            ContentType=content_type,
        )

        # Save metadata to Postgres
        conn = None
        try:
            conn = db.get_connection()
            blob_id = db.insert_blob_metadata(conn, key, filename, size, content_type, S3_BUCKET)
        finally:
            if conn:
                db.pool.putconn(conn)

        m.record_upload(size)
        m.record_direct_upload()
        m.record_request(time.time() - t0)

        elapsed_ms = (time.time() - t0) * 1000
        mem_mb = m.get_memory_usage_mb()
        if mem_mb > MEMORY_OOM_THRESHOLD_MB:
            m.record_memory_pressure(mem_mb)
            log.warning("UPLOAD %s  size=%d  %.0fms  MEM=%.1fMB  OOM_RISK!",
                        filename, size, elapsed_ms, mem_mb)
        else:
            log.info("UPLOAD %s  size=%d  %.0fms  MEM=%.1fMB",
                     filename, size, elapsed_ms, mem_mb)

        return {
            "status": "ok",
            "id": blob_id,
            "key": key,
            "filename": filename,
            "size_bytes": size,
            "upload_mode": "direct",
        }
    except HTTPException:
        m.record_request(time.time() - t0, error=True)
        raise
    except Exception as e:
        m.record_request(time.time() - t0, error=True)
        log.error("Upload failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# Presigned URL generation — app never touches blob bytes
# ---------------------------------------------------------------------------


@app.post("/generate-upload-url")
def generate_upload_url(
    filename: str = Query(..., description="Original filename"),
    content_type: str = Query("application/octet-stream"),
):
    """Generate a presigned PUT URL. Client uploads directly to S3.

    Available in presigned and cdn modes (state1_presigned_url, state2_cdn_cache).
    """
    t0 = time.time()
    try:
        if UPLOAD_MODE not in ("presigned", "cdn"):
            raise HTTPException(
                status_code=400,
                detail=f"Presigned URLs not available in {UPLOAD_MODE} mode. Use POST /upload instead.",
            )

        key = f"{uuid.uuid4().hex}/{filename}"
        s3 = get_s3()

        # Generate presigned PUT URL
        presigned = s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": S3_BUCKET,
                "Key": key,
                "ContentType": content_type,
            },
            ExpiresIn=PRESIGNED_URL_EXPIRY,
        )

        # Save metadata placeholder — actual size updated on download
        conn = None
        try:
            conn = db.get_connection()
            blob_id = db.insert_blob_metadata(conn, key, filename, 0, content_type, S3_BUCKET)
        finally:
            if conn:
                db.pool.putconn(conn)

        m.record_presigned_url()
        m.record_request(time.time() - t0)

        log.info("PRESIGNED PUT  key=%s  filename=%s  expiry=%ds", key, filename, PRESIGNED_URL_EXPIRY)

        return {
            "status": "ok",
            "id": blob_id,
            "key": key,
            "filename": filename,
            "upload_url": presigned,
            "expires_in": PRESIGNED_URL_EXPIRY,
            "upload_mode": UPLOAD_MODE,
        }
    except HTTPException:
        m.record_request(time.time() - t0, error=True)
        raise
    except Exception as e:
        m.record_request(time.time() - t0, error=True)
        log.error("Presigned URL generation failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# Download — mode-dependent behavior
#   direct: app fetches from S3 and streams to client (proxy)
#   presigned: app generates presigned GET URL (client downloads directly)
#   cdn: app redirects to CDN with cache headers
# ---------------------------------------------------------------------------


@app.get("/download/{key:path}")
def download_blob(key: str):
    """Download a blob. Behavior depends on UPLOAD_MODE.

    - direct: Fetch from S3 → stream to client (app is proxy, bytes pass through memory)
    - presigned: Generate presigned GET URL → 307 redirect (client fetches from S3)
    - cdn: Redirect to CDN endpoint with cache-control headers
    """
    t0 = time.time()
    try:
        if UPLOAD_MODE == "cdn" and CDN_BASE_URL:
            # Redirect to CDN — add cache headers
            m.record_cdn_cache_hit()
            m.record_download(0)  # size unknown since bytes don't pass through app
            m.record_request(time.time() - t0)
            return {"status": "redirect", "url": f"{CDN_BASE_URL}/{key}"}

        if UPLOAD_MODE == "presigned":
            # Generate presigned GET URL and redirect
            s3 = get_s3()
            presigned = s3.generate_presigned_url(
                "get_object",
                Params={"Bucket": S3_BUCKET, "Key": key},
                ExpiresIn=PRESIGNED_URL_EXPIRY,
            )
            m.record_presigned_download()
            m.record_download(0)
            m.record_request(time.time() - t0)
            log.info("PRESIGNED GET  key=%s", key)
            return {"status": "redirect", "url": presigned}

        # Direct mode: fetch from S3, stream to client
        s3 = get_s3()
        try:
            obj = s3.get_object(Bucket=S3_BUCKET, Key=key)
        except ClientError as e:
            if e.response["Error"]["Code"] == "NoSuchKey":
                m.record_request(time.time() - t0, error=True)
                raise HTTPException(status_code=404, detail="Blob not found")
            raise

        body = obj["Body"].read()
        content_type = obj.get("ContentType", "application/octet-stream")
        size = len(body)

        m.record_download(size)
        m.record_request(time.time() - t0)
        log.info("DOWNLOAD  key=%s  size=%d  %.0fms", key, size, (time.time() - t0) * 1000)

        from fastapi.responses import Response
        return Response(
            content=body,
            media_type=content_type,
            headers={
                "Content-Length": str(size),
                "X-Blob-Key": key,
            },
        )
    except HTTPException:
        m.record_request(time.time() - t0, error=True)
        raise
    except Exception as e:
        m.record_request(time.time() - t0, error=True)
        log.error("Download failed for key=%s: %s", key, e)
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# List blobs
# ---------------------------------------------------------------------------


@app.get("/blobs")
def list_blobs_endpoint(limit: int = 50, offset: int = 0):
    t0 = time.time()
    try:
        conn = None
        try:
            conn = db.get_connection()
            blobs = db.list_blobs(conn, limit, offset)
        finally:
            if conn:
                db.pool.putconn(conn)
        m.record_request(time.time() - t0)
        return {"blobs": blobs, "total": len(blobs), "upload_mode": UPLOAD_MODE}
    except Exception as e:
        m.record_request(time.time() - t0, error=True)
        log.error("List blobs failed: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# Blob info
# ---------------------------------------------------------------------------


@app.get("/blobs/{key:path}")
def get_blob_info(key: str):
    t0 = time.time()
    try:
        conn = None
        try:
            conn = db.get_connection()
            meta = db.get_blob_metadata(conn, key)
        finally:
            if conn:
                db.pool.putconn(conn)
        if not meta:
            m.record_request(time.time() - t0, error=True)
            raise HTTPException(status_code=404, detail="Blob not found")
        m.record_request(time.time() - t0)
        return meta
    except HTTPException:
        raise
    except Exception as e:
        m.record_request(time.time() - t0, error=True)
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080)
