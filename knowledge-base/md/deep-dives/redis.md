System designs can involve a dizzying array of different technologies, concepts and patterns, but one technology (arguably) stands above the rest in terms of its _versatility:_ Redis. This versatility is important in an interview setting because it allows you to go deep. Instead of learning about dozens of different technologies, you can learn a few useful ones and learn them deeply, which magnifies the chances that you're able to get to the level your interviewer is expecting.

Beyond versatility, Redis is great for its _simplicity_. Redis has a ton of features which resemble data structures you're probably used to from coding (hashes, sets, sorted sets, streams, etc) and which, given a few basics, are easy to reason about how they behave in a distributed system. While many databases involve a lot of magic (optimizers, query planners, etc), with only minor exceptions Redis has remained quite simple and good at what it does best: executing simple operations **fast**.

Ok, Redis is versatile, simple, and useful for system design interviews. Let's learn how it works.

## Redis Basics

Redis is a self-described "data structure store" written in C. It's in-memory 🫢 and single threaded 😱 making it very fast and easy to reason about.

One important reason you might not want to use Redis is because you need **durability**. While there are some reasonable strategies for (using Redis' Append-Only File AOF) to _minimize_ data loss, you don't get the same guarantees you might get from e.g. a relational database about commits being written to disk. This is an intentional tradeoff made by the Redis team in favor of speed, but alternative implementations (e.g. AWS' MemoryDB) will compromise a bit on speed to give you disk-based durability. If you need it, it's there!

Some of the most fundamental data structures supported by Redis:

- Strings

- Hashes (objects/dictionaries)

- Lists

- Sets

- Sorted Sets (Priority Queues)

- Bloom Filters (probabilistic set membership; allows false positives)

- Geospatial Indexes

- Time Series

In addition to simple data structures, Redis also supports different communication patterns like Pub/Sub and Streams, partially standing in for more complex setups like Apache Kafka or AWS SNS (Simple Notification Service) / SQS (Simple Queue Service).

The core structure underneath Redis is a key-value store. Keys are strings while values which can be any of the data structures supported by Redis: binary data and strings, sets, lists, hashes, sorted sets, etc. All objects in Redis have a key.

Redis logical model

The choice of keys is important as these keys might be stored in separate nodes based on your infrastructure configuration. Effectively, the way you organize the keys will be the way you organize your data and scale your Redis cluster.

### Commands

Redis' wire protocol is a custom query language comprised of simple strings which are used for all functionality of Redis. The CLI is really simple, you can literally connect to a Redis instance and run these commands from the CLI.

```
SET foo 1 
GET foo # Returns 1
INCR foo # Returns 2
XADD mystream * name Sara surname OConnor # Adds an item to a stream
```

The full set of commands is surprisingly readable, when grouped by data structure. As an example, Redis' Sets support simple operations like adding an element to the set (SADD), getting the number of elements or cardinality (SCARD, the count of set members), listing those elements (SMEMBERS) and checking existence (SISMEMBER) - close analogs to what you would have with a Set in any general purpose programming language.

### Infrastructure Configurations

Redis can run as a single node, with a high availability (HA) replica, or as a cluster. When operating as a cluster, Redis clients cache a set of "hash slots" which map keys to a specific node. This way clients can directly connect to the node which contains the data they are requesting.

Redis infrastructure configurations

Think of hash slots like a phone book: the client keeps a local map from slots to nodes. If a slot moves during rebalancing or failover, the server replies with MOVED and the client refreshes its map (e.g. via CLUSTER SHARDS).

Each node maintains some awareness of other nodes via a gossip protocol so, in limited instances, if you request a key from the wrong node you can be redirected to the correct node. But Redis' emphasis is on performance so hitting the correct endpoint first is a priority.

Compared to most databases, Redis clusters are surprisingly basic (and thus, have some pretty severe limitations on what they can do). Rather than solving scalability problems for you, Redis can be thought of as providing you some basic primitives on which you can solve them. As an example, with few exceptions, Redis expects all the data for a given request to be on a single node! **Choosing how to structure your keys is how you scale Redis.**

## Performance

Redis is really, really fast. Redis can handle O(100k) writes per second and read latency is often in the microsecond range. This scale makes some anti-patterns for other database systems actually feasible with Redis. As an example, firing off 100 SQL requests to generate a list of items with a SQL database is a terrible idea, you're better off writing a SQL query which returns all the data you need in one request. On the other hand, the overhead for doing the same with Redis is rather low - while it'd be great to avoid it if you can, it's doable.

This is completely a function of the in-memory nature of Redis. It's not a good fit for every use case, but it's a great fit for many.

## Capabilities

### Redis as a Cache

The most common deployment scenario of Redis is as a cache. In this case, the root keys and values of Redis map to the keys and values in our cache. Redis can distribute this hash map trivially across all the nodes of our cluster enabling us to scale without much fuss - if we need more capacity we simply add nodes to the cluster.

For example, you might cache a product under key product:123 with the value stored as a JSON blob or a Redis Hash containing fields like name, price, and inventoryCount.

When using Redis as a cache, you'll often employ a time to live (TTL) on each key. Redis guarantees you'll never read the value of a key after the TTL has expired and the TTL is used to decide which items to evict from the server - keeping the cache size manageable even in the case where you're trying to cache more items than memory allows.

Using Redis in this fashion doesn't solve one of the more important problems caches face: the "hot key" problem, though Redis is not unique in this respect vs alternatives like Memcached or other highly scaled databases like DynamoDB.

Redis as a cache

### Redis as a Distributed Lock

Another common use of Redis in system design settings is as a distributed lock. Occasionally we have data in our system and we need to maintain consistency during updates (e.g. the very common Design Ticketmaster system design question), or we need to make sure multiple people aren't performing an action at the same time (e.g. Design Uber).

Most databases (including Redis) will offer _some_ consistency guarantees. If your core database can provide consistency, don't rely on a distributed lock which may introduce extra complexity and issues. Your interviewer will likely ask you to think through the edge cases in order to make sure you really understand the concept.

A very simple distributed lock with a timeout might use the atomic increment (INCR) with a TTL. This is basically a shared counter. When we want to try to acquire the lock, we run INCR. If the response is 1 (i.e. we were the first person to try to grab the lock, so we own it!), we proceed. If the response is > 1 (i.e. someone else beat us and has the lock), we wait and retry again later. When we're done with the lock, we can DEL the key so that other processes can make use of it.

More sophisticated locks in Redis can use the Redlock algorithm together with fencing tokens if you want an airtight solution.

### Redis for Leaderboards

Redis' sorted sets maintain ordered data which can be queried in log time which make them appropriate for leaderboard applications. The high write throughput and low read latency make this especially useful for scaled applications where something like a SQL DB will start to struggle.

In Post Search we have a need to find the posts which contain a given keyword (e.g. "tiger") which have the most likes (e.g. "Tiger Woods made an appearance..." @ 500 likes).

We can use Redis' sorted sets to maintain a list of the top liked posts for a given keyword. Periodically, we can remove low-ranked posts to save space.

```
ZADD tiger_posts 500 "SomeId1" # Add the Tiger woods post
ZADD tiger_posts 1 "SomeId2" # Add some tweet about zoo tigers
ZREMRANGEBYRANK tiger_posts 0 -6 # Remove all but the top 5 posts
```

### Redis for Rate Limiting

As a data structure server, implementing a wide variety of rate limiting algorithms is possible. A common algorithm is a fixed-window rate limiter where we guarantee that the number of requests does not exceed N over some fixed window of time W.

Implementation of this in Redis is simple. When a request comes in, we increment (INCR) the key for our rate limiter and check the response. If the response is greater than N, we wait. If it's less than N, we can proceed. We call EXPIRE on our key so that after time period W, the value is reset.

If you need a sliding window, you can store timestamps in a Sorted Set per key and remove old entries before counting; run the check in Lua to keep it atomic.

### Redis for Proximity Search

Redis natively supports geospatial indexes with commands like GEOADD and GEOSEARCH. The basic commands are simple:

```
GEOADD key longitude latitude member # Adds "member" to the index at key "key"
GEOSEARCH key FROMLONLAT longitude latitude BYRADIUS radius unit # Searches the index at key "key" at specified position and radius
```

The search command, in this instance, runs in O(N+log(M)) time where N is the number of elements in the radius and M is the number of items inside the shape.

Why do we have both N and M? Redis' geospatial commands use geohashes under the hood to index the data. These geohashes allow us to grab candidates in grid-aligned bounding boxes. But these boxes are square and imprecise. A second pass takes the candidates and filters them to only include items that are within the exact radius.

### Redis for Event Sourcing

Redis' streams are append-only logs similar to Kafka's topics. The basic idea behind Redis streams is that we want to durably add items to a log and then have a distributed mechanism for consuming items from these logs. Redis solves this problem with streams (managed with commands like XADD) and consumer groups (commands like XREADGROUP and XCLAIM).

Redis streams and consumer groups

A simple example is a work queue. We want to add items to the queue and have them processed. At any point in time one of our workers might fail, and in these instances we'd like to re-process them once the failure is detected. With Redis streams we add items onto the queue with commands like XADD and have a single consumer group attached to the stream for our workers. This consumer group is maintaining a reference to the items processed via the stream and, in the case a worker fails, provides a way for a new worker to claim (XCLAIM) and restart processing that message.

### Redis for Pub/Sub

Redis natively supports a publish/subscribe (Pub/Sub) messaging pattern, allowing messages to be broadcast to multiple subscribers in real time. This is useful for building chat systems, real-time notifications, or any scenario where you want to decouple message producers from consumers (more discussion on this in our Realtime Updates pattern).

People frequently call out limitations of Redis Pub/Sub that are no longer true, e.g. Redis pub/sub is now sharded which enables scalability which was not possible in previous versions!

The basic commands are straightforward:

```
SPUBLISH channel message # Sends a message to all subscribers of 'channel' (the S prefix means "sharded")
SSUBSCRIBE channel # Listens for messages on 'channel'
```

When a client subscribes to a channel, it will receive any messages published to that channel as long as the connection remains open. This makes Pub/Sub great for ephemeral, real-time communication, but it's important to note that messages are not persisted—if a subscriber is offline when a message is published, it will miss that message entirely.

Pub/Sub clients **use a single connection to each node in the cluster** (rather than a connection per channel). Generally speaking, this means that in most cases you'll use a number of connections equal to the number of nodes in your cluster. It also means that you don't need millions of connections even if you have millions of channels!

Redis Pub/Sub

Redis Pub/Sub is simple and fast, but not durable. The delivery of messages is "at most once" which means that if a subscriber is offline when a message is published, it will miss that message entirely. If you need message persistence, delivery guarantees, or the ability to replay missed messages, consider using Redis Streams or a dedicated message broker like Kafka or RabbitMQ.

Pub/Sub is a great fit for interview scenarios where you need to demonstrate real-time communication patterns, but be ready to discuss its limitations and when you might need a more robust solution.

Need offline delivery or durable fan-out? Redis Streams are a good option or you can pair Pub/Sub with a queue (e.g., SNS→SQS, Kafka) or outbox pattern (i.e. write the messages to a database) so consumers can catch up later.

#### Can I roll my own Pub/Sub?

Some candidates recoil at the idea of using Redis' native Pub/Sub because they're concerned about scalability (often stemming from a misunderstanding, thinking that Pub/Sub uses a connection per channel). The typical proposal looks like this:

Instead of using Redis Pub/Sub, we'll create keys for each topic with the server address as a value. Then, when a user wants to publish a message to that topic, they can look up the key and send the message directly to that server.

While there may be some applications of this, it has some acute downsides.

First, the number of network hops is increased. With Pub/Sub, when we want to send a message, the pathway looks like this:

```
1. Client sends message to Pub/Sub node
2. Pub/Sub node dispatches message to all subscribers
```

Two network hops. With the homegrown Pub/Sub, the pathway looks like this:

```
1. Client requests subscribers for topic key from Redis
2. Redis responds with servers to contact
3. Client sends message to each server
```

Three network hops. The last hop is the most expensive because it's likely that we don't already have a TCP connection established to each subscriber. When we set up a Pub/Sub connection, we're establishing (and holding open) a TCP connection to each node. This makes the message quick to send. With our homegrown approach, we need to establish these new connections for each server before we send.

And next, we need to consider the resident memory cost. With Pub/Sub, we're only keeping track of channels that have active subscribers. When the last subscriber for a channel disconnects, the channel is removed from memory (publishes to that channel aren't received by anyone). With our homegrown approach, when a server goes down we need to somehow learn about it to remove the entry from our map. This may require some sort of heartbeat mechanism where each server reports "hey, I'm still alive listening to this topic", either explicitly or using a TTL. This adds a lot of complexity and chatter to the system, especially if the number of topics is high.

All said, if you have a use-case that seems like Pub/Sub, use Pub/Sub!

## Shortcomings and Remediations

### Hot Key Issues

If our load is not evenly distributed across the keys in our Redis cluster, we can run into a problem known as the "hot key" issue. To illustrate it, let's pretend we're using Redis to cache the details of items in our ecommerce store. We have lots of items so we scale our cluster to 100 nodes and our items are evenly spread across them. So far, so good. Now imagine one day we have a surge of interest for _one particular item_, so much that the volume for this item matches the volume for the rest of the items.

Hot key issue

Now the load on _one server_ is dramatically higher than the rest of the servers. Unless we were severely overprovisioned (i.e. we were only using a small % of the existing CPU on each node), this server is now going to start failing.

There are lots of potential solutions for this, all with tradeoffs.

- We can add an in-memory cache in our clients so they aren't making so many requests to Redis for the same data.

- We can store the same data in multiple keys and randomize the requests so they are spread across the cluster.

- We can add read replica instances and dynamically scale these with load.

For an interview setting, the important thing is that you recognize potential hot key issues (+) and that you proactively design remediations (++).

## Summary

Redis is a powerful, versatile, and simple tool you can use in system design interviews. Because Redis' capabilities are based on simple data structures, reasoning through the scaling implications of your decisions is straightforward: allowing you to go deep with your interviewer without needing to know a lot of details about Redis internals.

## SystemCraft: Token Bucket Rate Limiting

A token bucket rate limiter allows a fixed number of requests (tokens) per time window. Tokens are replenished at a steady rate. If tokens are exhausted, requests are rejected with HTTP 429. The bucket size determines the maximum burst capacity.

### Redis Implementation

The simplest Redis implementation uses `INCR` + `EXPIRE`:

```
-- Key: ratelimit:{client_id}:{window_ts}
-- window_ts = floor(now_seconds / window_size)

MULTI
  INCR ratelimit:user42:1716937200
  EXPIRE ratelimit:user42:1716937200 2
EXEC

-- If result > 50, reject with 429
```

### The Fixed-Window Weakness

Fixed-window rate limiters have a boundary problem: a client sending 50 requests at `t=0.99s` and 50 at `t=1.01s` passes both windows, achieving 100 requests in a fraction of a second despite a 50/s limit.

### SystemCraft Demo

In the **Rate Limiting scenario (state1_token_bucket)**, the API gateway enforces 50 tokens/second per client using Redis `DECR` with per-window TTL. Six clients share 200 req/s, each averaging ~33 req/s -- well under the limit, so all requests pass.

But when a single client exceeds the threshold, the fixed-window boundary becomes visible: the p99 latency chart shows requests passing in bursts at window edges. This is the intended weakness that motivates the student to upgrade to a sliding window in state2.

### Expected Failure Signals

| Signal | Expected Value | What It Means |
|--------|---------------|---------------|
| `rate_limited_429_total` | > 0 | Some requests are being rate-limited |
| `latency_p99_ms` | < 50ms | Rejected requests return fast (no backend call) |
| `error_rate_pct` | 0% | 429s are deliberate, not errors |
| `backend_timeout_total` | 0 | Backend protected from overload |

### Diagnostic Commands

```bash
# Check current token count for a client
redis-cli GET "ratelimit:user42:*"

# Run a load test targeting one client to trigger rate limiting
# Watch 429s in the metrics panel

# Check Redis keyspace to see active rate limit keys
redis-cli DBSIZE
redis-cli --scan --pattern "ratelimit:*"
```

## SystemCraft: Sliding Window Rate Limiting

The sliding window algorithm fixes the fixed-window boundary problem by tracking individual request timestamps instead of bucketing into fixed intervals. "How many requests in the last 1 second?" is answered precisely.

### Redis Sorted Set Implementation

```
-- Add current request timestamp
ZADD ratelimit:user42 {now_ms} {now_ms}

-- Remove entries older than the window
ZREMRANGEBYSCORE ratelimit:user42 0 {now_ms - window_ms}

-- Count remaining entries
ZCARD ratelimit:user42

-- If count > limit, reject; also remove the just-added entry
```

### The Race Condition

This three-step sequence (ZADD + ZREMRANGEBYSCORE + ZCARD) is **not atomic**. Between steps, another instance can insert its own timestamp. Both requests see `ZCARD <= limit` and pass, causing the effective rate to exceed the limit under high concurrency.

The fix is to wrap all three commands in a Lua script executed with `EVAL`, which guarantees atomic execution within Redis's single-threaded model.

### SystemCraft Demo

In the **Rate Limiting scenario (state2_sliding_window)**, the app uses Redis sorted sets with a 100-request limit over a 1000ms window. The timer-based cleanup removes expired timestamps before counting.

At moderate concurrency, the sliding window works correctly and is more accurate than the fixed window. But as traffic climbs, the race condition emerges: multiple concurrent requests from the same client period see counts below the limit and all pass. The effective rate exceeds 100/s despite the limit.

### Diagnostic Commands

```bash
# Check the sorted set for a client
redis-cli ZRANGE "ratelimit:user42" 0 -1 WITHSCORES

# Count current entries
redis-cli ZCARD "ratelimit:user42"

# Watch the race condition: run two concurrent curl loops against the same client
for i in $(seq 1 20); do curl -s http://localhost:8000/ &; done
# Check if the count exceeds the limit
redis-cli ZCARD "ratelimit:user42"
```

### Fix Path

Wrap the sorted set operations in an atomic Lua script:

```lua
-- Atomic sliding window check
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])

redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)

if count < limit then
    redis.call('ZADD', key, now, now)
    redis.call('EXPIRE', key, math.ceil(window / 1000) + 1)
    return 1  -- allowed
end
return 0  -- rate limited
```

## SystemCraft: Distributed Rate Limiting with Atomic Redis Operations

When multiple application instances share a rate limit counter, the counter must live in a shared store (Redis). The challenge is that non-atomic read-check-write sequences create race conditions across instances.

### The Distributed Race

Consider two app instances enforcing a 100 req/s limit for a client:
1. Instance A reads counter = 99, allows, increments to 100
2. Instance B reads counter = 99 (before A writes), allows, increments to 100

Both pass. Effective rate: 101. The read and write must be a single atomic operation.

### Fix with Redis Atomicity

Redis's single-threaded execution model means individual commands are atomic:
- `INCR`/`DECR` are atomic (check-and-increment in one step)
- `EVAL` runs an entire Lua script atomically
- `MULTI`/`EXEC` batches commands atomically (but can't use intermediate results)

For rate limiting, the solution is either:
1. **Token bucket with DECR**: `DECR key` then check result. If result < 0, the bucket is empty -- `INCR` to undo and reject. The undo step is a race, but it errs on the side of rejecting (safe).
2. **Lua script**: Encapsulate the entire check in `EVAL`, eliminating the undo step.

### SystemCraft Demo

In the **Rate Limiting scenario (state2_sliding_window)**, the race condition intensifies when multiple k6 virtual users hit the same client's rate limit simultaneously. Each virtual user simulates an independent app instance competing for the shared Redis counter. Without atomic Lua scripts, the effective rate limit drifts above the configured threshold.

### Diagnostic Commands

```bash
# Test atomicity: run concurrent INCR from multiple terminals
redis-cli --eval ratelimit_check.lua ratelimit:user42 , 100 1000

# Monitor race condition rate
redis-cli MONITOR | grep "ratelimit:user42"
```

### Fix Path

Use `EVAL` to execute a Lua script that checks and updates atomically. The script is the canonical fix for distributed rate limiting with Redis.

###### Test Your Knowledge

Take a quick 15 question quiz to test what you've learned.

Start Quiz

Mark as read

Next: Elasticsearch

## Comments

Comment

Anonymous
Posting as Abhishek Agarwal

###### The best mocks on the market.

Now up to 10% off

Learn More

Reading Progress

On This Page

Redis Basics

Commands

Infrastructure Configurations

Performance

Capabilities

Redis as a Cache

Redis as a Distributed Lock

Redis for Leaderboards

Redis for Rate Limiting

Redis for Proximity Search

Redis for Event Sourcing

Redis for Pub/Sub

Shortcomings and Remediations

Hot Key Issues

Summary

#### Schedule a mock interview

Meet with a FAANG senior+ engineer or manager and learn exactly what it takes to get the job.

Schedule a Mock Interview

###### Questions

Meta SWE Interview QuestionsAmazon SWE Interview QuestionsGoogle SWE Interview QuestionsOpenAI SWE Interview QuestionsEngineering Manager (EM) Interview Questions

###### Learn

Learn System DesignLearn DSALearn BehavioralLearn ML System DesignLearn Low Level DesignGuided Practice

###### Links

FAQPricingGift Mock InterviewsGift PremiumBecome a CoachOur CoachesHello Interview Premium

###### Legal

Terms and ConditionsPrivacy PolicySecurity

###### Contact

About UsProduct Support
7511 Greenwood Ave North
Unit #4238 Seattle
WA 98103

© 2026 Optick Labs Inc. All rights reserved.

 

Mark as read