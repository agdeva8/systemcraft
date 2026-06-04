CREATE TABLE IF NOT EXISTS jobs (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    salary_range TEXT NOT NULL DEFAULT '',
    posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed 5000 job listings across diverse categories
-- Each job has meaningful keywords in title/description for search relevance testing
INSERT INTO jobs (title, company, location, description, salary_range) VALUES
('Senior Software Engineer', 'TechCorp', 'San Francisco, CA', 'Build and maintain distributed systems. Experience with microservices, Kubernetes, and Go required. Lead a team of 5 engineers shipping production code daily.', '$180k - $250k'),
('Junior Frontend Developer', 'WebCo', 'Austin, TX', 'Build responsive React applications. Work with design team to implement pixel-perfect UIs. Knowledge of CSS Grid, Tailwind, and TypeScript preferred.', '$70k - $95k'),
('DevOps Engineer', 'CloudScale', 'Remote', 'Manage AWS infrastructure using Terraform and Ansible. Design CI/CD pipelines. Monitor production systems with Datadog and PagerDuty. On-call rotation required.', '$140k - $185k'),
('Data Scientist', 'MLWorks', 'New York, NY', 'Build machine learning models for fraud detection. Experience with Python, PyTorch, and SQL required. PhD preferred. Work with terabytes of transaction data.', '$160k - $220k'),
('Product Manager', 'BuildIt', 'Seattle, WA', 'Define product roadmap for SaaS platform. Gather requirements from customers. Work with engineering to ship features on schedule. B2B experience preferred.', '$130k - $175k'),
('Backend Engineer', 'DataFlow', 'Remote', 'Design REST APIs and GraphQL endpoints. Build event-driven systems with Kafka. Optimize PostgreSQL queries. Experience with Go or Rust preferred.', '$150k - $200k'),
('Full Stack Developer', 'StartupXYZ', 'Denver, CO', 'Build features end to end using React and Node.js. Deploy to AWS using Docker. Mentor junior engineers. Startup experience preferred. Equity included.', '$120k - $160k'),
('Mobile Developer', 'AppFactory', 'Los Angeles, CA', 'Build iOS and Android apps using React Native. Integrate with REST APIs. Push notifications, offline support, and performance optimization.', '$130k - $170k'),
('Security Engineer', 'SecureTech', 'Washington, DC', 'Perform penetration testing and vulnerability assessments. Design security policies. SOC 2 compliance experience. CISSP certification required.', '$150k - $210k'),
('Site Reliability Engineer', 'ReliableCloud', 'Remote', 'Maintain 99.99% uptime for cloud platform. Automate incident response. Performance tuning of Linux systems. Experience with Prometheus and Grafana.', '$160k - $210k'),
('QA Engineer', 'QualityFirst', 'Chicago, IL', 'Write automated test suites with Selenium and Cypress. Manual testing of new features. API testing with Postman. CI/CD integration with Jenkins.', '$90k - $120k'),
('Database Administrator', 'DataGuard', 'Phoenix, AZ', 'Manage PostgreSQL and MySQL clusters. Performance tuning, backup strategy, replication. Experience with AWS RDS and Aurora required.', '$130k - $170k'),
('Solutions Architect', 'CloudNative', 'Remote', 'Design cloud-native architectures for enterprise customers. Pre-sales technical support. AWS and Azure certifications required. Travel 30%.', '$180k - $240k'),
('AI Researcher', 'DeepMind Labs', 'San Francisco, CA', 'Research novel deep learning architectures. Publish at top conferences. Experience with transformer models and large-scale training. PhD required.', '$200k - $280k'),
('Engineering Manager', 'ScaleUp', 'New York, NY', 'Manage team of 8-12 engineers. Career development, performance reviews, hiring. Technical strategy for payments platform. Hands-on coding 20% of time.', '$190k - $250k'),
('Cloud Engineer', 'InfraStack', 'Portland, OR', 'Build cloud infrastructure with AWS CDK. Container orchestration with ECS and EKS. Networking, security groups, IAM policies. FinOps cost optimization.', '$140k - $185k'),
('Machine Learning Engineer', 'AICo', 'Boston, MA', 'Deploy ML models to production. Build feature pipelines. Model monitoring and retraining. Experience with MLflow, Kubeflow, and feature stores required.', '$160k - $215k'),
('Blockchain Developer', 'ChainWorks', 'Miami, FL', 'Develop smart contracts in Solidity. DeFi protocol design. Web3.js integration. Experience with Ethereum L2 scaling solutions preferred.', '$140k - $200k'),
('Technical Writer', 'DocWorks', 'Remote', 'Write API documentation and developer guides. Create tutorials and sample code. Experience with OpenAPI/Swagger. Knowledge of Markdown and static site generators.', '$80k - $110k'),
('Data Engineer', 'AnalyticsPro', 'Atlanta, GA', 'Build ETL pipelines with Apache Spark. Data warehouse design with Snowflake. Orchestration with Airflow. SQL optimization and data modeling.', '$140k - $185k');
