CAP theorem is routinely a point of confusion for candidates, but it is foundational to how you approach your design in an interview.

We'll explain what it is, how it works, and the practical tradeoffs you need to make when considering CAP theorem during the non-functional requirements phase of a system design interview.

## What is CAP Theorem?

At its core, CAP theorem states that in a distributed system, you can only have two out of three of the following properties:

- Consistency: All nodes see the same data at the same time. When a write is made to one node, all subsequent reads from any node will return that updated value.

- Availability: Every request to a non-failing node receives a response, without the guarantee that it contains the most recent version of the data.

- Partition Tolerance: The system continues to operate despite arbitrary message loss or failure of part of the system (i.e., network partitions between nodes).

Note that consistency in the context of the CAP theorem is quite different from the consistency guaranteed by ACID databases. Confusing, I know.

Here's the key insight that makes CAP theorem much simpler to reason about in interviews: In any distributed system, partition tolerance is a must. Network failures will happen, and your system needs to handle them.

This means that in practice, CAP theorem really boils down to a single choice: Do you prioritize consistency or availability when a network partition occurs?

Let's explore what this means through a practical example.

## Understanding CAP Theorem Through an Example

Imagine you're running a website with two servers - one in the USA and one in Europe. When a user updates their public profile (let's say their display name), here's what happens:

- User A connects to their closest server (USA) and updates their name

- This update is replicated to the server in Europe

- When User B in Europe views User A's profile, they see the updated name

Basic Replication

Everything works smoothly until we encounter a network partition - the connection between our USA and Europe servers goes down. Now we have a critical decision to make:

When User B tries to view User A's profile, should we:

- Option A: Return an error because we can't guarantee the data is up-to-date (choosing consistency)

- Option B: Show potentially stale data (choosing availability)

Network Partition

This is where CAP theorem becomes practical - we must choose between consistency and availability.

In the case, the answer is rather clear: we would rather show a user in Europe the old name of User A, rather than show an error. Seeing a stale name is better than seeing no name at all.

Let's look at some other real-world examples of this choice:

### When to Choose Consistency

Some systems absolutely require consistency, even at the cost of availability:

- Ticket Booking Systems: Imagine if User A booked seat 6A on a flight, but due to a network partition, User B sees the seat as available and books it too. You'd have two people showing up for the same seat!

- E-commerce Inventory: If Amazon has one toothbrush left and the system shows it as available to multiple users during a network partition, they could oversell their inventory.

- Financial Systems: Stock trading platforms need to show accurate, up-to-date order books. Showing stale data could lead to trades at incorrect prices.

### When to Choose Availability

The majority of systems can tolerate some inconsistency and should prioritize availability. In these cases, eventual consistency is fine. Meaning, the system will eventually become consistent, but it may take a few seconds or minutes.

- Social Media: If User A updates their profile picture, it's perfectly fine if User B sees the old picture for a few minutes.

- Content Platforms (like Netflix): If someone updates a movie description, showing the old description temporarily to some users isn't catastrophic.

- Review Sites (like Yelp): If a restaurant updates their hours, showing slightly outdated information briefly is better than showing no information at all.

The key question to ask yourself is: "Would it be catastrophic if users briefly saw inconsistent data?" If the answer is yes, choose consistency. If not, choose availability.

## CAP Theorem in System Design Interviews

Understanding CAP theorem matters because it should be one of the first things you discuss in a system design interview as it will have a meaningful impact on how you design your system.

In a system design interview, you typically begin by:

- Aligning on functional requirements (features)

- Defining non-functional requirements (system qualities)

When discussing non-functional requirements, CAP theorem should be your starting point. You need to ask the all important question: "Does this system need to prioritize consistency or availability?"

If you prioritize consistency, your design might include:

- Distributed Transactions: Ensuring multiple data stores (like cache and database) remain in sync through two-phase commit protocols. This adds complexity but guarantees consistency across all nodes. This means users will likely experience higher latency as the system ensures data is consistent across all nodes.

- Single-Node Solutions: Using a single database instance to avoid propagation issues entirely. While this limits scalability, it eliminates consistency challenges by having a single source of truth.

- Technology Choices:

Traditional RDBMSs (PostgreSQL, MySQL)

- Google Spanner

- DynamoDB (in strong consistency mode)

On the other hand, if you prioritize availability, your design can include:

- Multiple Replicas: Scaling to additional read replicas with asynchronous replication, allowing reads to be served from any replica even if it's slightly behind. This improves read performance and availability at the cost of potential staleness.

- Change Data Capture (CDC): Using CDC to track changes in the primary database and propagate them asynchronously to replicas, caches, and other systems. This allows the primary system to remain available while updates flow through the system eventually.

- Technology Choices:

Cassandra

- DynamoDB (in multiple availability zone configuration)

- Redis clusters

Most modern distributed databases offer configuration options for both consistency and availability. The key is understanding which to choose for your use case.

## Advanced CAP Theorem Considerations

If you're a junior or mid-level candidate, the previous sections are sufficient for most interviews. The following section covers more advanced concepts that might be relevant for senior and staff-level discussions.

As systems grow in complexity, the choice between consistency and availability isn't always binary. Modern distributed systems often require nuanced approaches that vary by feature and use case. Let's explore these advanced considerations.

Real-world systems frequently need both availability and consistency - just for different features. Let's look at two examples:

#### Example 1: Ticketmaster

Ticketmaster needs different consistency models for different features within the same system:

- Booking a seat at an event: Requires strong consistency to prevent double-booking as we discussed in the previous section.

- Viewing event details: Can prioritize availability (showing slightly outdated event descriptions is acceptable)

In an interview, you might say: "For this ticketing system, I'll prioritize consistency for booking transactions but optimize for availability when users are browsing and viewing events."

#### Example 2: Tinder

Similarly, Tinder has mixed requirements:

- Matching: Needs consistency. If both users swipe right at about the same time, they should both see the match immediately.

- Viewing a users profile: Can prioritize availability. Seeing a slightly outdated profile picture is acceptable if a user just updated their image.

In an interview, you might say: "For this dating app, I'll prioritize consistency for matching but optimize for availability when users are viewing profiles."

### Different Levels of Consistency

When discussing consistency in CAP theorem, people usually mean strong consistency - where all reads reflect the most recent write. However, understanding the spectrum of consistency models can help you make more nuanced design decisions:

**Strong Consistency**: All reads reflect the most recent write. This is the most expensive consistency model in terms of performance, but is necessary for systems that require absolute accuracy like bank account balances. This is what we have been discussing so far.

**Causal Consistency**: Related events appear in the same order to all users. This ensures logical ordering of dependent actions, such as ensuring comments on a post must appear after the post itself.

**Read-your-own-writes Consistency**: Users always see their own updates immediately, though other users might see older versions. This is commonly used in social media platforms where users expect to see their own profile updates right away.

**Eventual Consistency**: The system will become consistent over time but may temporarily have inconsistencies. This is the most relaxed form of consistency and is often used in systems like DNS where temporary inconsistencies are acceptable. This is the default behavior of most distributed databases and what we are implicitly choosing when we prioritize availability.

## Conclusion

CAP theorem is important. It sets the stage for how you approach your design in an interview and should not be overlooked.

But it doesn't need to be complicated. Just ask yourself: "Does every read need to read the most recent write?" If the answer is yes, you need to prioritize consistency. If the answer is no, you can prioritize availability.

## SystemCraft: Eventual Consistency in Fan-Out Systems

Eventual consistency is a consistency model where replicas are allowed to temporarily diverge, with the guarantee that they will converge to the same state if no new updates are made. It is the most common consistency model for systems that prioritize availability (AP in CAP terms).

### The Staleness Window

The key metric for eventual consistency is the **staleness window** -- how long a read can return stale data after a write commits. This window is a function of:
- Replication lag (async replication between nodes)
- Cache TTL (how long cached data lives before invalidation)
- Processing delay (if writes go through an async queue)

### SystemCraft Demo

In the **Fan-Out scenario (state2_write_amplification)**, the system uses a hybrid fan-out approach: writes fan out to both Postgres `feed_entries` and a Redis feed cache. The Redis cache has `FEED_CACHE_TTL=30s`.

When a celebrity user posts, followers reading from Redis see the post immediately (cache hit). But if a follower's cache entry has expired, they fall back to reading from Postgres. And if the cache has not yet been refreshed with the celebrity's latest post, the follower sees a stale feed -- missing that new post for up to 30 seconds.

This is eventual consistency in action. The system guarantees that **eventually** (within 30 seconds) all followers will see the post, but during that window, reads may return stale data. The trade-off is that cached reads are sub-millisecond, while reads that fall through to Postgres are 5-10ms -- a worthwhile exchange for a social feed where seconds of staleness are acceptable.

### Expected Failure Signals

| Signal | Expected Value | What It Means |
|--------|---------------|---------------|
| `redis_hit_ratio` | 50-80% | Some reads miss cache, hit PG |
| `latency_p99_ms` (cache hit) | < 5ms | Fast path |
| `latency_p99_ms` (cache miss) | 10-50ms | PG fallback |
| `write_amplification_avg` | > 50x | Each post fans out to 50+ rows |
| Staleness window | 0-30s | Controlled by `FEED_CACHE_TTL` |

### Diagnostic Commands

```bash
# Check Redis cache TTL on a feed key
redis-cli TTL "feed:user:42"

# See cache hit/miss ratio
redis-cli INFO stats | grep keyspace

# In the app, check feed staleness by comparing PG timestamp vs cache
curl http://localhost:8000/internals/feed?user_id=42
```

### Fix Path

Adjust `FEED_CACHE_TTL` based on your consistency requirements:
- **Lower TTL** (5-10s): tighter consistency, more database reads at cache expiry
- **Higher TTL** (60-120s): looser consistency, fewer database reads
- **Write-through invalidation**: actively invalidate feed caches when a followed user posts, eliminating the staleness window entirely at the cost of write complexity

###### Test Your Knowledge

Take a quick 15 question quiz to test what you've learned.

Start Quiz

Mark as read

Next: Numbers to Know

## Comments

Comment

Anonymous
Posting as Abhishek Agarwal

###### The best mocks on the market.

Now up to 10% off

Learn More

Reading Progress

On This Page

What is CAP Theorem?

Understanding CAP Theorem Through an Example

When to Choose Consistency

When to Choose Availability

CAP Theorem in System Design Interviews

Advanced CAP Theorem Considerations

Different Levels of Consistency

Conclusion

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