import logging
import os
import time
from collections import deque

log = logging.getLogger("consistency")

# ── HTTP request metrics ──────────────────────────────────────────────────
request_count = 0
request_errors = 0

# Latency history for p99 approximation (circular buffer, last 2000 requests)
_LATENCY_HISTORY = []
_LATENCY_HISTORY_SIZE = 2000

# ── Transfer counters ─────────────────────────────────────────────────────
transfer_count = 0
transfer_errors = 0
transfer_amount_sum = 0.0

# ── State 0: No transaction — double-spend tracking ───────────────────────
double_spend_total = 0
# Cumulative discrepancy in total system balance vs expected $100,000
inconsistent_balance_events = 0

# ── State 1: 2PC — lock contention tracking ───────────────────────────────
blocked_transfers = 0           # transfers that had to wait for a row lock
lock_wait_ms_total = 0          # cumulative ms spent waiting for row locks
lock_wait_count = 0             # number of times lock wait was recorded

# ── State 2: Saga — eventual consistency tracking ─────────────────────────
saga_in_progress = 0            # sagas currently between debit and credit commit
saga_compensated_total = 0      # total compensated (rolled back) saga steps
saga_failed_total = 0           # total failed saga steps (could not compensate)
eventual_consistency_gap = 0.0  # total balance deviation from expected $100,000

# ── Account state tracking ──────────────────────────────────────────────────
# Expected total balance: 10 accounts * $10,000 = $100,000
EXPECTED_TOTAL_BALANCE = 100000.00

# Recent transfers for /recent-events endpoint
recent_transfers = deque(maxlen=30)

# CPU tracking
_cpu_start = os.times()


def record_request(elapsed: float, error: bool = False):
    global request_count, request_errors
    request_count += 1
    _LATENCY_HISTORY.append(elapsed)
    if len(_LATENCY_HISTORY) > _LATENCY_HISTORY_SIZE:
        _LATENCY_HISTORY.pop(0)
    if error:
        request_errors += 1


def p99_latency() -> float:
    """Return approximate p99 latency in seconds from the recent history buffer."""
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.99)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]


def avg_latency() -> float:
    """Return mean latency in seconds."""
    if not _LATENCY_HISTORY:
        return 0.0
    return sum(_LATENCY_HISTORY) / len(_LATENCY_HISTORY)


def record_transfer(from_acct: str, to_acct: str, amount: float, success: bool = True):
    global transfer_count, transfer_errors, transfer_amount_sum
    if success:
        transfer_count += 1
        transfer_amount_sum += amount
        recent_transfers.appendleft({
            "from": from_acct, "to": to_acct, "amount": amount,
            "status": "completed", "ts": int(time.time() * 1000),
        })
    else:
        transfer_errors += 1
        recent_transfers.appendleft({
            "from": from_acct, "to": to_acct, "amount": amount,
            "status": "failed", "ts": int(time.time() * 1000),
        })


def record_double_spend(from_acct: str, to_acct: str, amount: float):
    global double_spend_total, inconsistent_balance_events
    double_spend_total += 1
    inconsistent_balance_events += 1
    log.warning("DOUBLE-SPEND detected: %s -> %s for $%.2f",
                from_acct, to_acct, amount)


def record_lock_wait(wait_ms: float):
    global blocked_transfers, lock_wait_ms_total, lock_wait_count
    blocked_transfers += 1
    lock_wait_ms_total += wait_ms
    lock_wait_count += 1


def avg_lock_wait_ms() -> float:
    if lock_wait_count == 0:
        return 0.0
    return lock_wait_ms_total / lock_wait_count


def record_saga_progress():
    global saga_in_progress
    saga_in_progress += 1


def record_saga_completed():
    global saga_in_progress
    saga_in_progress = max(0, saga_in_progress - 1)


def record_saga_compensated(from_acct: str, amount: float):
    global saga_compensated_total, saga_in_progress
    saga_compensated_total += 1
    saga_in_progress = max(0, saga_in_progress - 1)
    log.warning("SAGA COMPENSATED: reversed debit of $%.2f from %s", amount, from_acct)


def record_saga_failed(from_acct: str, amount: float):
    global saga_failed_total, saga_in_progress
    saga_failed_total += 1
    saga_in_progress = max(0, saga_in_progress - 1)
    log.error("SAGA FAILED: could not compensate debit of $%.2f from %s", amount, from_acct)


def update_consistency_gap(actual_total: float):
    global eventual_consistency_gap
    eventual_consistency_gap = abs(EXPECTED_TOTAL_BALANCE - actual_total)
    if eventual_consistency_gap > 0.01:
        global inconsistent_balance_events
        inconsistent_balance_events += 1


def get_recent_transfers():
    return list(recent_transfers)


def process_cpu_seconds_total() -> float:
    """Cumulative CPU seconds used by this process (user + system)."""
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)
