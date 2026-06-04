"""
Bank Transfer — Consistency Scenario

Three transfer modes demonstrating distributed transaction patterns:

  state0 (no_txn):  No BEGIN/COMMIT wrapping. Double-spend race condition
                    under concurrent transfers. System balance drifts.

  state1 (2pc):     PREPARE TRANSACTION + COMMIT PREPARED. Atomic transfers
                    but row locks block concurrent transfers → p99 spikes.

  state2 (saga):    Saga pattern: separate local transactions for debit/credit
                    with compensating rollback. Eventual consistency.
"""

import asyncio
import json
import logging
import os
import random
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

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


class SuppressPollAccessLogs(logging.Filter):
    _POLLED = {"/health", "/metrics", "/logs", "/recent-events", "/accounts",
               "/saga-logs", "/transfer-logs", "/total-balance"}

    def filter(self, record):
        msg = record.getMessage()
        for path in self._POLLED:
            if f"GET {path} " in msg or f"GET {path}?" in msg:
                return False
        return True


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("consistency")
log.setLevel(logging.DEBUG)
logging.getLogger("uvicorn.access").addFilter(SuppressPollAccessLogs())

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

TRANSFER_MODE = os.getenv("TRANSFER_MODE", "no_txn")
DB_POOL_SIZE = db.DB_POOL_SIZE

# Account IDs for random transfer routing
ACCOUNT_IDS = db.ACCOUNT_IDS
HOT_ACCOUNTS = db.HOT_ACCOUNTS

# ---------------------------------------------------------------------------
# Background consistency checker
# ---------------------------------------------------------------------------

_consistency_stop = threading.Event()
_consistency_thread = None
_consistency_lock = threading.Lock()
_consistency_data = {"total_balance": 100000.00, "expected": 100000.00, "gap": 0.0,
                     "double_spend_count": 0, "checked_at": time.time()}


def _consistency_check_loop():
    """Background daemon thread: check total system balance every 2s."""
    while not _consistency_stop.is_set():
        _consistency_stop.wait(2.0)
        if _consistency_stop.is_set():
            break
        try:
            total = db.get_total_balance()
            gap = abs(100000.00 - total)
            with _consistency_lock:
                _consistency_data.update({
                    "total_balance": total,
                    "expected": 100000.00,
                    "gap": gap,
                    "double_spend_count": m.double_spend_total,
                    "checked_at": time.time(),
                })
            m.update_consistency_gap(total)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== Bank Transfer starting (mode=%s) ===", TRANSFER_MODE)
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", DB_POOL_SIZE, db.DATABASE_URL.split("@")[-1])
    if TRANSFER_MODE == "2pc":
        log.info("  TWO_PC_HOLD_MS=%d  HOT_ACCOUNTS=%s", db.TWO_PC_HOLD_MS, HOT_ACCOUNTS)
    elif TRANSFER_MODE == "saga":
        log.info("  SAGA_CREDIT_FAILURE_RATE=%.0f%%", db.SAGA_CREDIT_FAILURE_RATE * 100)

    loop = asyncio.get_running_loop()
    await loop.run_in_executor(None, db.init_pool)

    # Start background consistency checker
    _consistency_stop.clear()
    global _consistency_thread
    _consistency_thread = threading.Thread(
        target=_consistency_check_loop, daemon=True, name="consistency-check"
    )
    _consistency_thread.start()

    log.info("=== Ready to serve ===")
    yield
    log.info("Shutting down — closing pool")
    _consistency_stop.set()
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ── Pydantic models ────────────────────────────────────────────────────────


class TransferBody(BaseModel):
    from_account: str
    to_account: str
    amount: float


# ── Endpoints ──────────────────────────────────────────────────────────────


@app.get("/health")
def health():
    """Health check with transfer state and pool stats."""
    pool_stats = db.get_pool_stats()

    with _consistency_lock:
        cs = dict(_consistency_data)

    accounts_ok = cs["gap"] < 0.01

    return {
        "status": "degraded" if not accounts_ok else "ok",
        "mode": TRANSFER_MODE,
        "pool_used": pool_stats["used"],
        "pool_size": DB_POOL_SIZE,
        "accounts_consistent": accounts_ok,
        "total_balance": cs["total_balance"],
        "consistency_gap": round(cs["gap"], 2),
        "transfers": m.transfer_count,
        "transfer_errors": m.transfer_errors,
        "double_spend_total": m.double_spend_total,
        "blocked_transfers": m.blocked_transfers,
        "saga_in_progress": m.saga_in_progress,
        "saga_compensated": m.saga_compensated_total,
    }


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    """Prometheus-style metrics consumed by the backend collector."""
    pool_stats = db.get_pool_stats()
    total_balance = db.get_total_balance()
    gap = abs(100000.00 - total_balance)

    lines = [
        # Backend collector expects these exact metric names
        f"http_request_latency_seconds {m.p99_latency():.4f}",
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"db_connections_active {pool_stats['used']}",
        f"db_connections_waiting {db.get_waiting_count()}",
        f"db_pool_size {DB_POOL_SIZE}",
        f"db_pool_connections_used {pool_stats['used']}",
        # Transfer-specific metrics
        f"transfer_count_total {m.transfer_count}",
        f"transfer_errors_total {m.transfer_errors}",
        f"transfer_amount_sum {m.transfer_amount_sum:.2f}",
        # State 0: no-txn metrics
        f"double_spend_total {m.double_spend_total}",
        f"consistency_gap {gap:.2f}",
        # State 1: 2PC metrics
        f"blocked_transfers {m.blocked_transfers}",
        f"lock_wait_ms_avg {m.avg_lock_wait_ms():.2f}",
        # State 2: saga metrics
        f"saga_in_progress {m.saga_in_progress}",
        f"saga_compensated_total {m.saga_compensated_total}",
        f"saga_failed_total {m.saga_failed_total}",
        f"eventual_consistency_gap {m.eventual_consistency_gap:.2f}",
        # CPU
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
    ]
    return "\n".join(lines) + "\n"


@app.get("/accounts")
def list_accounts():
    """List all accounts with balances."""
    accounts = db.get_all_accounts()
    total = sum(a["balance"] for a in accounts)
    return {
        "accounts": accounts,
        "total": total,
        "expected": 100000.00,
        "gap": abs(100000.00 - total),
        "consistent": abs(100000.00 - total) < 0.01,
    }


@app.get("/accounts/{account_id}")
def get_account(account_id: str):
    """Get a single account by ID."""
    account = db.get_account(account_id)
    if not account:
        raise HTTPException(status_code=404, detail=f"Account {account_id} not found")
    return account


@app.get("/total-balance")
def total_balance():
    """Get the current total balance across all accounts (should stay at $100,000)."""
    total = db.get_total_balance()
    gap = abs(100000.00 - total)
    return {
        "total_balance": total,
        "expected": 100000.00,
        "gap": round(gap, 2),
        "consistent": gap < 0.01,
        "mode": TRANSFER_MODE,
    }


@app.post("/transfer")
def transfer(body: TransferBody):
    """Execute a money transfer between two accounts.

    Behavior depends on TRANSFER_MODE env var:
    - no_txn: Separate UPDATEs, race condition enables double-spends
    - 2pc: PREPARE TRANSACTION + COMMIT PREPARED, row locks cause contention
    - saga: Two local transactions with compensating rollback on failure

    If from_account or to_account is "random", a random account from the pool
    is selected. In state1 (2PC), "random" hot accounts are biased toward
    HOT_ACCOUNTS to create contention.
    """
    t0 = time.time()

    # Resolve accounts
    if body.from_account == "random" or not body.from_account:
        if TRANSFER_MODE == "2pc" and random.random() < 0.7:
            from_acct = random.choice(HOT_ACCOUNTS)
        else:
            from_acct = random.choice(ACCOUNT_IDS)
    else:
        from_acct = body.from_account

    if body.to_account == "random" or not body.to_account:
        if TRANSFER_MODE == "2pc" and random.random() < 0.7:
            to_acct = random.choice(HOT_ACCOUNTS)
            # Ensure from != to
            attempts = 0
            while to_acct == from_acct and attempts < 10:
                to_acct = random.choice(HOT_ACCOUNTS)
                attempts += 1
        else:
            to_acct = random.choice(ACCOUNT_IDS)
            attempts = 0
            while to_acct == from_acct and attempts < 10:
                to_acct = random.choice(ACCOUNT_IDS)
                attempts += 1
    else:
        to_acct = body.to_account

    # Validate amount
    if body.amount <= 0:
        m.record_request(time.time() - t0, error=True)
        raise HTTPException(status_code=400, detail="Amount must be positive")

    # Execute transfer
    amount = round(body.amount, 2)
    result = db.transfer(from_acct, to_acct, amount)

    elapsed = time.time() - t0
    success = result["status"] == "completed"

    m.record_transfer(from_acct, to_acct, amount, success=success)
    m.record_request(elapsed, error=not success)

    if not success:
        raise HTTPException(status_code=500 if "compensation_failed" in result else 409,
                            detail=result)

    response = {
        "status": "completed" if success else result["status"],
        "from_account": from_acct,
        "to_account": to_acct,
        "amount": amount,
        "mode": TRANSFER_MODE,
        "latency_ms": round(elapsed * 1000, 2),
    }
    if "txn_id" in result:
        response["txn_id"] = result["txn_id"]
    if "saga_id" in result:
        response["saga_id"] = result["saga_id"]
    return response


@app.get("/transfer-logs")
def transfer_logs(limit: int = 50):
    """Return recent transfer log entries."""
    logs = db.get_recent_transfer_logs(limit)
    return {"transfers": logs, "count": len(logs)}


@app.get("/saga-logs")
def saga_logs(limit: int = 20):
    """Return recent saga log entries (state2 only)."""
    logs = db.get_saga_logs(limit)
    return {"sagas": logs, "count": len(logs)}


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


@app.get("/recent-events")
def recent_events():
    """Return recent transfer events."""
    return {"transfers": m.get_recent_transfers()}


@app.get("/stats")
def transfer_stats():
    """Aggregate transfer stats by mode and status."""
    stats = db.get_transfer_stats()
    return {
        "mode": TRANSFER_MODE,
        "transfer_stats": stats,
        "double_spend_total": m.double_spend_total,
        "blocked_transfers": m.blocked_transfers,
        "avg_lock_wait_ms": round(m.avg_lock_wait_ms(), 2),
        "saga_in_progress": m.saga_in_progress,
        "saga_compensated_total": m.saga_compensated_total,
        "saga_failed_total": m.saga_failed_total,
        "consistency_gap": round(m.eventual_consistency_gap, 2),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="::", port=8080)
