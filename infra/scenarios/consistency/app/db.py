"""Database layer for the Bank Transfer consistency scenario.

Three transfer modes controlled by TRANSFER_MODE env var:
  - "no_txn" (state0): Separate UPDATEs without BEGIN/COMMIT — double-spend race.
  - "2pc"    (state1): PREPARE TRANSACTION + COMMIT PREPARED — blocks under contention.
  - "saga"   (state2): Two local transactions + compensating rollback — eventual consistency.
"""

import logging
import os
import threading
import time
import uuid

import psycopg2
import psycopg2.pool
import psycopg2.extras
from psycopg2 import sql

import metrics as m

log = logging.getLogger("consistency")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/consistency")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "20"))
DB_MIN_POOL_SIZE = int(os.getenv("DB_MIN_POOL_SIZE", "5"))
POOL_CHECKOUT_TIMEOUT = float(os.getenv("POOL_CHECKOUT_TIMEOUT", "5.0"))
POOL_RETRY_MAX = 40
POOL_RETRY_DELAY = 3.0

# Transfer mode: "no_txn" | "2pc" | "saga"
TRANSFER_MODE = os.getenv("TRANSFER_MODE", "no_txn")

# Saga-specific: probability (0.0-1.0) that the credit step fails,
# triggering a compensating transaction. Default 0.15 = 15% failure rate.
SAGA_CREDIT_FAILURE_RATE = float(os.getenv("SAGA_CREDIT_FAILURE_RATE", "0.15"))

# 2PC-specific: extra delay (ms) to hold row locks, simulating coordinator work.
TWO_PC_HOLD_MS = int(os.getenv("TWO_PC_HOLD_MS", "100"))

pool = None
_conn_semaphore = None
_waiting_count = 0
_wait_lock = threading.Lock()

# Account IDs used for transfers
ACCOUNT_IDS = [
    "account_A", "account_B", "account_C", "account_D", "account_E",
    "account_F", "account_G", "account_H", "account_I", "account_J",
]

# Hot accounts for contention simulation (state1: 2PC)
HOT_ACCOUNTS = os.getenv("HOT_ACCOUNTS", "account_A,account_B,account_C,account_D").split(",")


def init_pool():
    global pool, _conn_semaphore
    last_err = None
    for attempt in range(POOL_RETRY_MAX):
        try:
            pool = psycopg2.pool.ThreadedConnectionPool(
                minconn=DB_MIN_POOL_SIZE,
                maxconn=DB_POOL_SIZE,
                dsn=DATABASE_URL,
            )
            _conn_semaphore = threading.BoundedSemaphore(DB_POOL_SIZE)
            log.info("Postgres pool ready: min=%d max=%d (mode=%s)",
                     DB_MIN_POOL_SIZE, DB_POOL_SIZE, TRANSFER_MODE)
            return
        except psycopg2.OperationalError as e:
            last_err = e
            if attempt < POOL_RETRY_MAX - 1:
                log.warning("DB pool init attempt %d/%d failed: %s — retrying in %.1fs",
                            attempt + 1, POOL_RETRY_MAX, e, POOL_RETRY_DELAY)
                time.sleep(POOL_RETRY_DELAY)
    raise last_err


def close_pool():
    global pool
    if pool:
        pool.closeall()
        pool = None


def _acquire_conn(timeout: float = None) -> psycopg2.extensions.connection:
    global _waiting_count
    if _conn_semaphore is None:
        raise RuntimeError("Pool not initialized")
    if timeout is None:
        timeout = POOL_CHECKOUT_TIMEOUT

    if _conn_semaphore.acquire(blocking=False):
        return pool.getconn()

    with _wait_lock:
        _waiting_count += 1
    try:
        acquired = _conn_semaphore.acquire(timeout=timeout)
        if not acquired:
            raise TimeoutError(
                f"DB connection pool exhausted: no connection available after {timeout:.1f}s"
            )
        return pool.getconn()
    finally:
        with _wait_lock:
            _waiting_count -= 1


def _release_conn(conn):
    if pool and conn:
        pool.putconn(conn)
    if _conn_semaphore:
        try:
            _conn_semaphore.release()
        except ValueError:
            pass


def get_waiting_count() -> int:
    return _waiting_count


def get_pool_stats():
    if not pool:
        return {"used": 0, "size": DB_POOL_SIZE}
    used = len(pool._used) if hasattr(pool, "_used") else (DB_POOL_SIZE - len(pool._pool))
    return {"used": used, "size": DB_POOL_SIZE}


# ── Balance queries ────────────────────────────────────────────────────────


def get_account(account_id: str) -> dict:
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT id, balance, updated_at FROM accounts WHERE id = %s", (account_id,))
        row = cur.fetchone()
        cur.close()
        if row:
            return {"id": row[0], "balance": float(row[1]), "updated_at": row[2].isoformat()}
        return None
    except Exception as e:
        log.warning("get_account(%s) error: %s", account_id, e)
        return None
    finally:
        if conn:
            _release_conn(conn)


def get_all_accounts() -> list:
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT id, balance, updated_at FROM accounts ORDER BY id")
        rows = [{"id": r[0], "balance": float(r[1]), "updated_at": r[2].isoformat()} for r in cur.fetchall()]
        cur.close()
        return rows
    except Exception as e:
        log.warning("get_all_accounts error: %s", e)
        return []
    finally:
        if conn:
            _release_conn(conn)


def get_total_balance() -> float:
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT COALESCE(SUM(balance), 0) FROM accounts")
        total = float(cur.fetchone()[0])
        cur.close()
        return total
    except Exception as e:
        log.warning("get_total_balance error: %s", e)
        return 0.0
    finally:
        if conn:
            _release_conn(conn)


def get_recent_transfer_logs(limit: int = 50) -> list:
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            "SELECT id, from_account, to_account, amount, status, mode, txn_id, saga_id, error_msg, created_at "
            "FROM transfer_log ORDER BY id DESC LIMIT %s",
            (limit,),
        )
        rows = [
            {
                "id": r[0], "from_account": r[1], "to_account": r[2],
                "amount": float(r[3]), "status": r[4], "mode": r[5],
                "txn_id": r[6], "saga_id": r[7], "error_msg": r[8],
                "created_at": r[9].isoformat(),
            }
            for r in cur.fetchall()
        ]
        cur.close()
        return rows
    except Exception as e:
        log.warning("get_recent_transfer_logs error: %s", e)
        return []
    finally:
        if conn:
            _release_conn(conn)


def get_saga_logs(limit: int = 20) -> list:
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            "SELECT saga_id, step, status, from_account, to_account, amount, error_msg, updated_at "
            "FROM saga_log ORDER BY updated_at DESC LIMIT %s",
            (limit,),
        )
        rows = [
            {
                "saga_id": r[0], "step": r[1], "status": r[2],
                "from_account": r[3], "to_account": r[4], "amount": float(r[5]) if r[5] else 0,
                "error_msg": r[6], "updated_at": r[7].isoformat(),
            }
            for r in cur.fetchall()
        ]
        cur.close()
        return rows
    except Exception as e:
        log.warning("get_saga_logs error: %s", e)
        return []
    finally:
        if conn:
            _release_conn(conn)


def get_transfer_stats() -> dict:
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            "SELECT mode, status, COUNT(*) FROM transfer_log GROUP BY mode, status"
        )
        rows = cur.fetchall()
        cur.close()
        stats = {}
        for mode, status, cnt in rows:
            key = f"{mode}_{status}"
            stats[key] = cnt
        return stats
    except Exception:
        return {}
    finally:
        if conn:
            _release_conn(conn)


# ── Transfer implementations ───────────────────────────────────────────────


def transfer(from_account: str, to_account: str, amount: float) -> dict:
    """Execute a transfer in the configured TRANSFER_MODE.

    Returns dict with status, txn_id, and any error info.
    """
    if TRANSFER_MODE == "2pc":
        return _transfer_2pc(from_account, to_account, amount)
    elif TRANSFER_MODE == "saga":
        return _transfer_saga(from_account, to_account, amount)
    else:
        return _transfer_no_txn(from_account, to_account, amount)


def _transfer_no_txn(from_account: str, to_account: str, amount: float) -> dict:
    """State 0: No transaction wrapping — deliberate double-spend race condition.

    Step 1: SELECT balance (no lock)
    Step 2: UPDATE debit (auto-commit, no BEGIN)
    Step 3: UPDATE credit (auto-commit, separate operation)

    Between steps 2 and 3, another concurrent transfer can read stale balances.
    If step 3 fails, money is lost — debit happened but credit never did.

    The race window is explicitly widened by a small sleep between debit and credit.
    """
    txn_id = str(uuid.uuid4())[:8]
    conn = None

    try:
        conn = _acquire_conn()
        conn.autocommit = True  # No explicit transaction wrapping
        cur = conn.cursor()

        # Step 1: Check balance (no lock)
        cur.execute("SELECT balance FROM accounts WHERE id = %s", (from_account,))
        row = cur.fetchone()
        if not row:
            _release_conn(conn)
            return {"status": "failed", "error": f"Account {from_account} not found", "txn_id": txn_id}
        balance = float(row[0])
        if balance < amount:
            _release_conn(conn)
            return {"status": "failed", "error": "Insufficient funds", "txn_id": txn_id}

        # Step 2: Debit — auto-committed immediately
        cur.execute(
            "UPDATE accounts SET balance = balance - %s, updated_at = NOW() WHERE id = %s",
            (amount, from_account),
        )
        # Auto-committed (autocommit=True)

        # Insert transfer log (debit recorded, credit pending)
        cur.execute(
            "INSERT INTO transfer_log (from_account, to_account, amount, status, mode, txn_id) "
            "VALUES (%s, %s, %s, 'debit_done', %s, %s)",
            (from_account, to_account, amount, TRANSFER_MODE, txn_id),
        )

        # ── RACE WINDOW: intentional delay between debit and credit ──
        # During this window, another concurrent request can read the old
        # balance of from_account (SELECT above) and also initiate a debit,
        # causing a double-spend.
        race_window_ms = int(os.getenv("RACE_WINDOW_MS", "15"))
        if race_window_ms > 0:
            time.sleep(race_window_ms / 1000.0)

        # Step 3: Credit — separate auto-committed statement
        try:
            cur.execute(
                "UPDATE accounts SET balance = balance + %s, updated_at = NOW() WHERE id = %s",
                (amount, to_account),
            )
        except Exception as credit_err:
            # Credit failed but debit already committed — money is lost!
            log.error("CREDIT FAILED after debit committed: %s -> %s $%.2f — MONEY LOST!",
                      from_account, to_account, amount)
            cur.execute(
                "UPDATE transfer_log SET status = 'credit_failed', error_msg = %s WHERE txn_id = %s",
                (str(credit_err), txn_id),
            )
            cur.close()
            _release_conn(conn)
            # This is the double-spend / consistency failure — debit committed, credit failed
            m.record_double_spend(from_account, to_account, amount)
            return {"status": "failed", "error": f"Credit failed after debit: {credit_err}",
                    "txn_id": txn_id, "double_spend": True}

        # Mark transfer complete
        cur.execute(
            "UPDATE transfer_log SET status = 'completed' WHERE txn_id = %s",
            (txn_id,),
        )
        cur.close()
        _release_conn(conn)

        # Check for inconsistency by comparing total balance
        total = get_total_balance()
        m.update_consistency_gap(total)

        return {"status": "completed", "txn_id": txn_id}

    except TimeoutError:
        if conn:
            _release_conn(conn)
        return {"status": "failed", "error": "DB pool exhausted", "txn_id": txn_id}
    except Exception as e:
        log.error("Transfer (no_txn) failed: %s", e)
        if conn:
            try:
                cur = conn.cursor()
                cur.execute(
                    "INSERT INTO transfer_log (from_account, to_account, amount, status, mode, txn_id, error_msg) "
                    "VALUES (%s, %s, %s, 'error', %s, %s, %s)",
                    (from_account, to_account, amount, TRANSFER_MODE, txn_id, str(e)),
                )
            except Exception:
                pass
            _release_conn(conn)
        return {"status": "failed", "error": str(e), "txn_id": txn_id}


def _transfer_2pc(from_account: str, to_account: str, amount: float) -> dict:
    """State 1: Two-Phase Commit (PREPARE TRANSACTION + COMMIT PREPARED).

    Both account updates happen inside a single PostgreSQL transaction.
    Row-level locks are acquired on both accounts at UPDATE time and held
    until COMMIT — other concurrent transfers targeting the same accounts
    will block, causing serialization and latency spikes under contention.

    PREPARE TRANSACTION writes the transaction state to pg_twophase,
    ensuring durability across a crash. COMMIT PREPARED releases the locks.
    The TWO_PC_HOLD_MS delay between PREPARE and COMMIT simulates
    coordinator round-trip latency and amplifies lock contention.
    """
    txn_id = str(uuid.uuid4())[:8]
    conn = None
    t0 = time.time()

    try:
        conn = _acquire_conn()
        conn.autocommit = True  # We manage transactions explicitly
        cur = conn.cursor()

        # Check balance first (outside the 2PC transaction to avoid lock if insufficient)
        cur.execute("SELECT balance FROM accounts WHERE id = %s", (from_account,))
        row = cur.fetchone()
        if not row:
            _release_conn(conn)
            return {"status": "failed", "error": f"Account {from_account} not found", "txn_id": txn_id}
        if float(row[0]) < amount:
            _release_conn(conn)
            return {"status": "failed", "error": "Insufficient funds", "txn_id": txn_id}

        # ── BEGIN the 2PC transaction ──
        # Both UPDATEs acquire row-level locks that persist until COMMIT PREPARED
        lock_start = time.time()
        cur.execute("BEGIN")

        try:
            cur.execute(
                "UPDATE accounts SET balance = balance - %s, updated_at = NOW() WHERE id = %s",
                (amount, from_account),
            )
            cur.execute(
                "UPDATE accounts SET balance = balance + %s, updated_at = NOW() WHERE id = %s",
                (amount, to_account),
            )

            # Log the transfer
            cur.execute(
                "INSERT INTO transfer_log (from_account, to_account, amount, status, mode, txn_id) "
                "VALUES (%s, %s, %s, 'prepared', %s, %s)",
                (from_account, to_account, amount, TRANSFER_MODE, txn_id),
            )

            # PREPARE — writes durable state to pg_twophase, locks still held
            prepare_name = f"txn_{txn_id}"
            cur.execute(sql.SQL("PREPARE TRANSACTION {}").format(sql.Identifier(prepare_name)))

            # ── Simulate coordinator round-trip latency ──
            # Locks are still held here — other transfers on the same accounts block
            lock_wait_ms = (time.time() - lock_start) * 1000
            if lock_wait_ms > 1.0:  # Only record if meaningful wait occurred
                m.record_lock_wait(lock_wait_ms)

            if TWO_PC_HOLD_MS > 0:
                time.sleep(TWO_PC_HOLD_MS / 1000.0)

            # COMMIT PREPARED — releases locks, transaction durable
            cur.execute(sql.SQL("COMMIT PREPARED {}").format(sql.Identifier(prepare_name)))

            # Mark transfer complete
            cur.execute(
                "UPDATE transfer_log SET status = 'completed' WHERE txn_id = %s",
                (txn_id,),
            )

        except Exception as txn_err:
            # Rollback the prepared transaction if it exists
            try:
                cur.execute("ROLLBACK")
            except Exception:
                pass
            # Also try to rollback prepared if already prepared
            try:
                cur.execute(sql.SQL("ROLLBACK PREPARED {}").format(sql.Identifier(f"txn_{txn_id}")))
            except Exception:
                pass
            cur.close()
            _release_conn(conn)
            return {"status": "failed", "error": str(txn_err), "txn_id": txn_id}

        elapsed_ms = (time.time() - t0) * 1000
        cur.close()
        _release_conn(conn)

        # Only record lock wait if this was a slow transfer (indicates contention)
        if elapsed_ms > TWO_PC_HOLD_MS * 1.5:
            m.record_lock_wait(elapsed_ms - TWO_PC_HOLD_MS)

        return {"status": "completed", "txn_id": txn_id, "latency_ms": round(elapsed_ms, 2)}

    except TimeoutError:
        if conn:
            _release_conn(conn)
        return {"status": "failed", "error": "DB pool exhausted", "txn_id": txn_id}
    except Exception as e:
        log.error("Transfer (2pc) failed: %s", e)
        if conn:
            try:
                cur = conn.cursor()
                cur.execute(
                    "INSERT INTO transfer_log (from_account, to_account, amount, status, mode, txn_id, error_msg) "
                    "VALUES (%s, %s, %s, 'error', %s, %s, %s)",
                    (from_account, to_account, amount, TRANSFER_MODE, txn_id, str(e)),
                )
            except Exception:
                pass
            _release_conn(conn)
        return {"status": "failed", "error": str(e), "txn_id": txn_id}


def _transfer_saga(from_account: str, to_account: str, amount: float) -> dict:
    """State 2: Saga pattern with compensating transactions.

    Saga = sequence of local transactions. Each step commits independently.
    If a step fails, compensating transactions undo prior steps.

    Step 1 (debit): BEGIN; UPDATE from_account -= amount; COMMIT
    Step 2 (credit): BEGIN; UPDATE to_account += amount; COMMIT

    If step 2 fails, compensating action: BEGIN; UPDATE from_account += amount; COMMIT

    Between step 1 commit and step 2 commit, balances are TEMPORARILY inconsistent.
    The saga_log table tracks progress for recovery.
    SAGA_CREDIT_FAILURE_RATE controls the probability of credit step failure
    (to demonstrate compensating transactions in action).
    """
    saga_id = str(uuid.uuid4())
    conn = None

    try:
        # ── Step 1: Debit (local transaction) ──────────────────────
        conn = _acquire_conn()
        conn.autocommit = True
        cur = conn.cursor()

        # Check balance
        cur.execute("SELECT balance FROM accounts WHERE id = %s", (from_account,))
        row = cur.fetchone()
        if not row:
            _release_conn(conn)
            return {"status": "failed", "error": f"Account {from_account} not found", "saga_id": saga_id}
        if float(row[0]) < amount:
            _release_conn(conn)
            return {"status": "failed", "error": "Insufficient funds", "saga_id": saga_id}

        # Begin debit transaction
        cur.execute("BEGIN")
        try:
            cur.execute(
                "UPDATE accounts SET balance = balance - %s, updated_at = NOW() WHERE id = %s",
                (amount, from_account),
            )
            cur.execute(
                "INSERT INTO saga_log (saga_id, step, status, from_account, to_account, amount) "
                "VALUES (%s, 'debit', 'completed', %s, %s, %s)",
                (saga_id, from_account, to_account, amount),
            )
            cur.execute(
                "INSERT INTO transfer_log (from_account, to_account, amount, status, mode, saga_id) "
                "VALUES (%s, %s, %s, 'saga_debit_done', %s, %s)",
                (from_account, to_account, amount, TRANSFER_MODE, saga_id),
            )
            cur.execute("COMMIT")
        except Exception as debit_err:
            cur.execute("ROLLBACK")
            # Debit failed — saga aborted, no compensation needed
            cur.execute(
                "INSERT INTO saga_log (saga_id, step, status, from_account, amount, error_msg) "
                "VALUES (%s, 'debit', 'failed', %s, %s, %s)",
                (saga_id, from_account, amount, str(debit_err)),
            )
            cur.close()
            _release_conn(conn)
            return {"status": "failed", "error": f"Debit failed: {debit_err}", "saga_id": saga_id}

        cur.close()
        _release_conn(conn)

        # Saga in progress — balances temporarily inconsistent
        m.record_saga_progress()

        # ── Simulated failure for demonstration ────────────────────
        # Random credit step failure to show compensating transactions
        import random
        if random.random() < SAGA_CREDIT_FAILURE_RATE:
            # Credit step fails — execute compensating transaction
            conn2 = _acquire_conn()
            conn2.autocommit = True
            cur2 = conn2.cursor()

            failure_reason = "Credit account temporarily unavailable (simulated)"
            log.warning("SAGA %s: credit step FAILED — %s", saga_id[:8], failure_reason)

            try:
                cur2.execute("BEGIN")
                # Compensating transaction: reverse the debit
                cur2.execute(
                    "UPDATE accounts SET balance = balance + %s, updated_at = NOW() WHERE id = %s",
                    (amount, from_account),
                )
                cur2.execute(
                    "UPDATE saga_log SET status = 'compensated', error_msg = %s, updated_at = NOW() "
                    "WHERE saga_id = %s AND step = 'debit'",
                    (failure_reason, saga_id),
                )
                cur2.execute(
                    "INSERT INTO saga_log (saga_id, step, status, from_account, to_account, amount, error_msg) "
                    "VALUES (%s, 'credit', 'compensated', %s, %s, %s, %s)",
                    (saga_id, from_account, to_account, amount, failure_reason),
                )
                cur2.execute(
                    "UPDATE transfer_log SET status = 'saga_credit_failed_compensated', error_msg = %s "
                    "WHERE saga_id = %s AND status = 'saga_debit_done'",
                    (failure_reason, saga_id),
                )
                cur2.execute("COMMIT")
                m.record_saga_compensated(from_account, amount)
            except Exception as comp_err:
                cur2.execute("ROLLBACK")
                log.error("SAGA %s: compensation FAILED — %s", saga_id[:8], comp_err)
                m.record_saga_failed(from_account, amount)
                cur2.close()
                _release_conn(conn2)
                return {"status": "failed", "error": f"Compensation failed: {comp_err}",
                        "saga_id": saga_id, "compensation_failed": True}

            cur2.close()
            _release_conn(conn2)
            return {"status": "compensated", "saga_id": saga_id,
                    "message": "Credit step failed; debit reversed via compensating transaction"}

        # ── Step 2: Credit (local transaction) ─────────────────────
        conn3 = _acquire_conn()
        conn3.autocommit = True
        cur3 = conn3.cursor()

        try:
            cur3.execute("BEGIN")
            cur3.execute(
                "UPDATE accounts SET balance = balance + %s, updated_at = NOW() WHERE id = %s",
                (amount, to_account),
            )
            cur3.execute(
                "INSERT INTO saga_log (saga_id, step, status, from_account, to_account, amount) "
                "VALUES (%s, 'credit', 'completed', %s, %s, %s)",
                (saga_id, from_account, to_account, amount),
            )
            cur3.execute(
                "UPDATE transfer_log SET status = 'completed' WHERE saga_id = %s",
                (saga_id,),
            )
            cur3.execute("COMMIT")
        except Exception as credit_err:
            cur3.execute("ROLLBACK")
            # Credit failed — compensating transaction needed
            m.record_saga_compensated(from_account, amount)
            log.warning("SAGA %s: credit step failed in commit — compensating", saga_id[:8])

            # Execute compensation
            cur3.execute("BEGIN")
            try:
                cur3.execute(
                    "UPDATE accounts SET balance = balance + %s, updated_at = NOW() WHERE id = %s",
                    (amount, from_account),
                )
                cur3.execute(
                    "UPDATE saga_log SET status = 'compensated', error_msg = %s, updated_at = NOW() "
                    "WHERE saga_id = %s AND step = 'debit'",
                    (str(credit_err), saga_id),
                )
                cur3.execute(
                    "INSERT INTO saga_log (saga_id, step, status, error_msg) "
                    "VALUES (%s, 'credit', 'compensated', %s)",
                    (saga_id, str(credit_err)),
                )
                cur3.execute(
                    "UPDATE transfer_log SET status = 'saga_credit_failed_compensated', error_msg = %s "
                    "WHERE saga_id = %s",
                    (str(credit_err), saga_id),
                )
                cur3.execute("COMMIT")
            except Exception as comp_err:
                cur3.execute("ROLLBACK")
                log.error("SAGA %s: compensation FAILED — %s", saga_id[:8], comp_err)
                m.record_saga_failed(from_account, amount)
                cur3.close()
                _release_conn(conn3)
                return {"status": "failed", "error": f"Compensation failed: {comp_err}",
                        "saga_id": saga_id, "compensation_failed": True}

            cur3.close()
            _release_conn(conn3)
            return {"status": "compensated", "saga_id": saga_id,
                    "message": "Credit failed; debit reversed via compensating transaction"}

        cur3.close()
        _release_conn(conn3)

        m.record_saga_completed()

        # Check eventual consistency
        total = get_total_balance()
        m.update_consistency_gap(total)

        return {"status": "completed", "saga_id": saga_id}

    except TimeoutError:
        if conn:
            _release_conn(conn)
        return {"status": "failed", "error": "DB pool exhausted", "saga_id": saga_id}
    except Exception as e:
        log.error("Transfer (saga) failed: %s", e)
        m.record_saga_failed(from_account if 'from_account' in dir() else "unknown", amount if 'amount' in dir() else 0)
        return {"status": "failed", "error": str(e), "saga_id": saga_id}
