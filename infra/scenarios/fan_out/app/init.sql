-- fan_out scenario: Twitter-style feed system
-- Data model for demonstrating fan-out-on-write vs fan-out-on-read tradeoffs

-- Users table
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    follower_count INT NOT NULL DEFAULT 0,
    following_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Follow relationships (uni-directional)
CREATE TABLE IF NOT EXISTS follows (
    follower_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (follower_id, followee_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id);

-- Posts created by users
CREATE TABLE IF NOT EXISTS posts (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_posts_user_id ON posts(user_id);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at DESC);

-- Pre-computed feed entries (fan-out-on-write: one row per (follower, post))
-- This is the write-amplification target: one post from a popular user creates
-- many rows here, consuming DB connections and I/O.
CREATE TABLE IF NOT EXISTS feed_entries (
    id BIGSERIAL PRIMARY KEY,
    owner_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id INT NOT NULL,
    author_id INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_feed_entries_owner ON feed_entries(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_entries_post ON feed_entries(post_id);

-- Seed data: users with varying follower counts to demonstrate write amplification
-- user 1 (celebrity): ~1000 followers — write amplification = 1000x
-- user 2 (popular): ~500 followers
-- user 3 (average): ~100 followers
-- user 4-1003: regular users following various people

DO $$
DECLARE
    total_users INT := 1003;
    i INT;
BEGIN
    -- Create celebrity/popular users first
    INSERT INTO users (id, username, follower_count) VALUES
        (1, 'celebrity_user', 0),
        (2, 'popular_user', 0),
        (3, 'avg_user', 0)
    ON CONFLICT (id) DO NOTHING;

    -- Create followers (users 4-1003)
    FOR i IN 4..total_users LOOP
        INSERT INTO users (id, username, follower_count) VALUES
            (i, 'user_' || i, 0)
        ON CONFLICT (id) DO NOTHING;
    END LOOP;

    -- Everyone follows celebrity user (user 1)
    FOR i IN 4..total_users LOOP
        INSERT INTO follows (follower_id, followee_id) VALUES (i, 1) ON CONFLICT DO NOTHING;
        UPDATE users SET follower_count = follower_count + 1 WHERE id = 1;
        UPDATE users SET following_count = following_count + 1 WHERE id = i;
    END LOOP;

    -- Half follow popular user (user 2) — users 4..503
    FOR i IN 4..503 LOOP
        INSERT INTO follows (follower_id, followee_id) VALUES (i, 2) ON CONFLICT DO NOTHING;
        UPDATE users SET following_count = following_count + 1 WHERE id = i;
    END LOOP;
    UPDATE users SET follower_count = 500 WHERE id = 2;

    -- ~100 follow average user (user 3) — users 4..103
    FOR i IN 4..103 LOOP
        INSERT INTO follows (follower_id, followee_id) VALUES (i, 3) ON CONFLICT DO NOTHING;
        UPDATE users SET following_count = following_count + 1 WHERE id = i;
    END LOOP;
    UPDATE users SET follower_count = 100 WHERE id = 3;

    -- Seed 20 posts per user (creates initial feed data for fan-out-on-write mode)
    FOR i IN 1..3 LOOP
        FOR j IN 1..20 LOOP
            INSERT INTO posts (user_id, content) VALUES
                (i, 'Post ' || j || ' from user ' || i || ': Exploring distributed systems at scale.')
            ON CONFLICT DO NOTHING;
        END LOOP;
    END LOOP;

END $$;
