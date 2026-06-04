-- Bank Transfer schema: accounts, transfer_log, saga_log

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    balance DECIMAL(15,2) NOT NULL DEFAULT 10000.00,
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS transfer_log (
    id SERIAL PRIMARY KEY,
    from_account TEXT NOT NULL,
    to_account TEXT NOT NULL,
    amount DECIMAL(15,2) NOT NULL,
    status TEXT NOT NULL DEFAULT 'completed',
    mode TEXT NOT NULL,
    txn_id TEXT,
    saga_id TEXT,
    error_msg TEXT,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS saga_log (
    saga_id TEXT NOT NULL,
    step TEXT NOT NULL CHECK (step IN ('debit', 'credit')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'compensated', 'failed')),
    from_account TEXT,
    to_account TEXT,
    amount DECIMAL(15,2),
    error_msg TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW(),
    PRIMARY KEY (saga_id, step)
);

-- Seed accounts with $10,000 each (10 accounts, $100,000 total)
INSERT INTO accounts (id, balance) VALUES
    ('account_A', 10000.00),
    ('account_B', 10000.00),
    ('account_C', 10000.00),
    ('account_D', 10000.00),
    ('account_E', 10000.00),
    ('account_F', 10000.00),
    ('account_G', 10000.00),
    ('account_H', 10000.00),
    ('account_I', 10000.00),
    ('account_J', 10000.00)
ON CONFLICT (id) DO NOTHING;
