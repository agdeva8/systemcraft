"""
Generate additional job listings and insert them into Postgres.
Run DURING image build (preinit phase). Idempotent — skips if jobs already seeded.
Total: 5000 jobs (20 from init.sql + 4980 generated here).
"""
import os
import random
import psycopg2

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/analytics")
TOTAL_JOBS = 5000

TITLES = [
    "Senior Software Engineer", "Junior Developer", "Staff Engineer", "Principal Architect",
    "DevOps Engineer", "SRE", "Platform Engineer", "Cloud Architect", "Cloud Engineer",
    "Data Scientist", "Data Engineer", "ML Engineer", "AI Engineer", "NLP Engineer",
    "Frontend Developer", "Backend Developer", "Full Stack Developer", "Mobile Developer",
    "iOS Developer", "Android Developer", "React Developer", "Angular Developer", "Vue Developer",
    "Security Engineer", "Security Architect", "Penetration Tester", "SOC Analyst",
    "Product Manager", "Technical PM", "Program Manager", "Scrum Master",
    "QA Engineer", "SDET", "Test Automation Engineer", "Performance Engineer",
    "Database Administrator", "Data Architect", "BI Developer", "Analytics Engineer",
    "Solutions Architect", "Enterprise Architect", "Systems Architect", "Technical Architect",
    "Engineering Manager", "VP of Engineering", "CTO", "Tech Lead",
    "Blockchain Developer", "Smart Contract Developer", "Web3 Engineer", "DeFi Developer",
    "Network Engineer", "Systems Administrator", "IT Support", "Help Desk Specialist",
    "Technical Writer", "UX Designer", "UI Designer", "Product Designer",
    "Sales Engineer", "Customer Success Engineer", "Support Engineer", "Field Engineer",
    "Embedded Systems Engineer", "Firmware Engineer", "Hardware Engineer", "IoT Engineer",
    "Game Developer", "Graphics Programmer", "AR/VR Developer", "Unity Developer",
    "Bioinformatics Engineer", "Research Scientist", "Applied Scientist", "Quantum Computing Researcher",
    "RPA Developer", "Salesforce Developer", "SAP Consultant", "ERP Developer",
    "Sitecore Developer", "AEM Developer", "Drupal Developer", "WordPress Developer",
]

COMPANIES = [
    "TechCorp", "WebWorks", "CloudScale", "MLWorks", "BuildIt", "DataFlow", "StartupXYZ",
    "AppFactory", "SecureTech", "ReliableCloud", "QualityFirst", "DataGuard", "CloudNative",
    "DeepMind Labs", "ScaleUp", "InfraStack", "AICo", "ChainWorks", "DocWorks", "AnalyticsPro",
    "FinTech Innovations", "HealthHub", "EduLearn", "ShopStream", "LogiChain",
    "GreenPower", "RoboWorks", "CyberShield", "SpaceXplore", "BioGen",
]

LOCATIONS = [
    "San Francisco, CA", "New York, NY", "Seattle, WA", "Austin, TX",
    "Boston, MA", "Denver, CO", "Chicago, IL", "Los Angeles, CA",
    "Portland, OR", "Miami, FL", "Atlanta, GA", "Phoenix, AZ",
    "Washington, DC", "Remote", "Remote US", "Remote EMEA",
]

SALARY_RANGES = [
    "$70k - $95k", "$90k - $120k", "$120k - $160k", "$130k - $175k",
    "$140k - $185k", "$150k - $200k", "$160k - $210k", "$160k - $220k",
    "$180k - $240k", "$180k - $250k", "$190k - $250k", "$200k - $280k",
    "$80k - $110k", "$100k - $140k", "$110k - $150k", "$140k - $200k",
]

DESCRIPTION_TEMPLATES = [
    "Build and maintain {tech} systems. Experience with {stack} required. {extra}",
    "Design and implement {tech} solutions. Work with {stack}. {extra}",
    "Develop scalable {tech} applications using {stack}. {extra}",
    "Lead the {tech} team building next-gen products with {stack}. {extra}",
    "Architect {tech} infrastructure supporting millions of users. Stack: {stack}. {extra}",
    "Optimize {tech} pipelines and improve developer experience with {stack}. {extra}",
    "Own the {tech} roadmap and deliver features using {stack}. {extra}",
    "Drive {tech} strategy across multiple teams. Core stack: {stack}. {extra}",
    "Mentor junior engineers in {tech} best practices. Hands-on with {stack}. {extra}",
    "Research and prototype new {tech} approaches. Experiment with {stack}. {extra}",
    "Migrate legacy {tech} systems to modern {stack}. {extra}",
    "Secure {tech} infrastructure against threats. Tooling: {stack}. {extra}",
    "Monitor and tune {tech} performance. Observability with {stack}. {extra}",
    "Scale {tech} platform to handle 10x growth. Built on {stack}. {extra}",
    "Automate {tech} workflows and reduce toil. Using {stack}. {extra}",
]

TECH_STACKS = [
    "Python, Django, PostgreSQL", "Go, Kubernetes, gRPC", "Java, Spring Boot, MySQL",
    "Node.js, Express, MongoDB", "Rust, Actix, PostgreSQL", "C#, .NET, SQL Server",
    "Ruby, Rails, Redis", "Scala, Akka, Cassandra", "Kotlin, Ktor, Postgres",
    "TypeScript, Next.js, Prisma", "Elixir, Phoenix, Postgres", "Clojure, Datomic",
    "Python, FastAPI, Redis", "Go, NATS, CockroachDB", "Java, Quarkus, Kafka",
]

EXTRA_SENTENCES = [
    "On-call rotation one week per month.",
    "Fully remote with quarterly offsites.",
    "Equity package included.",
    "Unlimited PTO policy.",
    "401k with 6% match.",
    "Health, dental, vision fully covered.",
    "Annual learning budget $5000.",
    "Relocation assistance available.",
    "4-day workweek option.",
    "Home office stipend $2000.",
    "Parental leave 6 months fully paid.",
    "Sabbatical every 4 years.",
    "Work from anywhere policy.",
    "Catered lunch daily.",
    "Gym membership reimbursement.",
]


def generate_jobs(conn, existing_count: int, target: int):
    needed = target - existing_count
    if needed <= 0:
        print(f"Already have {existing_count} jobs in database ({target} target) — skipping seed")
        return

    print(f"Generating {needed} additional job listings (target: {target})...")
    random.seed(42)

    cur = conn.cursor()
    # Build batch INSERT; use parameterized query for safety
    rows = []
    for _ in range(needed):
        title = random.choice(TITLES)
        company = random.choice(COMPANIES)
        location = random.choice(LOCATIONS)
        salary = random.choice(SALARY_RANGES)
        tech = random.choice(TECH_STACKS)
        template = random.choice(DESCRIPTION_TEMPLATES)
        description = template.format(
            tech=title.split()[-1] if len(title.split()) > 1 else "software",
            stack=tech,
            extra=random.choice(EXTRA_SENTENCES),
        )
        days_ago = random.randint(0, 90)
        rows.append((title, company, location, description, salary, days_ago))

    chunk_size = 500
    for chunk_start in range(0, len(rows), chunk_size):
        chunk = rows[chunk_start:chunk_start + chunk_size]
        values_sql = ", ".join(
            ["(%s, %s, %s, %s, %s, NOW() - (%s || ' days')::INTERVAL)"] * len(chunk)
        )
        flat_params = []
        for row in chunk:
            flat_params.extend(row)
        cur.execute(
            f"INSERT INTO jobs (title, company, location, description, salary_range, posted_at) VALUES {values_sql}",
            flat_params,
        )
        conn.commit()
        print(f"  Inserted {min(chunk_start + chunk_size, len(rows))}/{len(rows)} jobs")

    cur.close()
    # Verify final count
    cur = conn.cursor()
    cur.execute("SELECT count(*) FROM jobs")
    final = cur.fetchone()[0]
    cur.close()
    print(f"Done — {final} total jobs in database")


if __name__ == "__main__":
    conn = psycopg2.connect(DATABASE_URL)
    try:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM jobs")
        count = cur.fetchone()[0]
        cur.close()
        generate_jobs(conn, count, TOTAL_JOBS)
    finally:
        conn.close()
