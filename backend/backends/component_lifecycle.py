"""Data-driven component lifecycle for the single-container (supervisord) model.

Adding a new addable tech to a scenario means adding ONE entry here — no edits
to docker_backend's add/remove logic. The DockerBackend executes these specs
generically.

Lifecycle spec shape (all keys optional):

    "add": {
        "supervisor_program": {"name", "command", "priority"},  # write conf + update
        "pre_commands":  [ argv, ... ],          # run before start (e.g. init/format)
        "start":         ["service", ...],       # supervisorctl start
        "health_wait":   {"cmd": argv, "expect": str, "timeout": float,
                          "interval": float, "cmd_timeout": float (optional, default 30s),
                          "error": str},
        "post_commands": [ argv, ... ],          # run after healthy (e.g. create topic)
        "env_set":       {KEY: VALUE, ...},      # rewrite /etc/app_env
        "env_unset":     [KEY, ...],
        "restart_app":   bool,                   # restart app to re-read env
    },
    "remove": {                                  # generic stop+rm conf always runs;
        "env_set": {...}, "env_unset": [...], "restart_app": bool,  # these are extra
    }

`argv` is a list passed to docker exec. Use ["sh", "-c", "<script>"] for shell.
"""

import json


# ── Reusable shell snippets (kept here so they stay readable, not JSON-escaped) ──

_KAFKA_KRAFT_FORMAT = """mkdir -p /var/lib/kafka/data
if test -f /var/lib/kafka/data/meta.properties; then
    echo ALREADY_FORMATTED
else
    KAFKA_CLUSTER_ID=$(/opt/kafka/bin/kafka-storage.sh random-uuid)
    echo "Generated Kafka cluster ID: $KAFKA_CLUSTER_ID"
    cat > /opt/kafka/config/kraft/server.properties << 'EOFKAFKA'
process.roles=broker,controller
node.id=1
controller.quorum.voters=1@localhost:9093
listeners=PLAINTEXT://:9092,CONTROLLER://:9093
advertised.listeners=PLAINTEXT://localhost:9092
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
controller.listener.names=CONTROLLER
log.dirs=/var/lib/kafka/data
num.partitions=6
offsets.topic.replication.factor=1
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
EOFKAFKA
    /opt/kafka/bin/kafka-storage.sh format -t "$KAFKA_CLUSTER_ID" -c /opt/kafka/config/kraft/server.properties
    echo "Kafka storage formatted"
fi
"""

_KAFKA_PORT_CHECK = (
    "import socket; s=socket.socket(); s.settimeout(2); "
    "s.connect(('localhost',9092)); s.close(); print('OK')"
)


LIFECYCLE: dict[str, dict] = {
    "redis": {
        "add": {
            "supervisor_program": {
                "name": "redis",
                "command": "redis-server /etc/redis/redis.conf",
                "priority": 20,
            },
            "start": ["redis"],
        },
        # remove: generic stop + rm conf + update (no extra steps)
    },

    "kafka": {
        "add": {
            "pre_commands": [["sh", "-c", _KAFKA_KRAFT_FORMAT]],
            "start": ["kafka"],
            "health_wait": {
                "cmd": ["python3", "-c", _KAFKA_PORT_CHECK],
                "expect": "OK",
                "timeout": 120.0,
                "interval": 2.0,
                "cmd_timeout": 120.0,
                "error": "kafka broker did not reach port 9092 within 120s",
            },
            "post_commands": [[
                "/opt/kafka/bin/kafka-topics.sh", "--create",
                "--topic", "events",
                "--bootstrap-server", "localhost:9092",
                "--partitions", "6",
                "--replication-factor", "1",
                "--if-not-exists",
            ]],
            "env_set": {
                "INGEST_MODE": "async",
                "ENABLE_KAFKA": "true",
                "KAFKA_PARTITIONS": "6",
                "KAFKA_CONSUMERS": "6",
                "DB_POOL_SIZE": "20",
            },
            "restart_app": True,
        },
        "remove": {
            # Reverting env + restarting app is what actually stops the
            # consumer threads running inside the app process.
            "env_set": {
                "INGEST_MODE": "sync",
                "ENABLE_KAFKA": "false",
                "DB_POOL_SIZE": "5",
            },
            "env_unset": ["KAFKA_PARTITIONS", "KAFKA_CONSUMERS"],
            "restart_app": True,
        },
    },
}


# ── Helpers used by DockerBackend ──────────────────────────────────────────────

_SUPERVISOR_TEMPLATE = """[program:{name}]
command={command}
user=root
autostart=true
autorestart=true
priority={priority}
startretries=3
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/{name}.log
stderr_logfile=/var/log/supervisor/{name}.log"""


def render_supervisor_program(prog: dict) -> str:
    """Render a supervisor [program] block from a spec dict."""
    return _SUPERVISOR_TEMPLATE.format(
        name=prog["name"],
        command=prog["command"],
        priority=prog.get("priority", 50),
    )


def build_env_rewrite_argv(env_set: dict, env_unset: list) -> list[str]:
    """Build a `python3 -c` argv that rewrites /etc/app_env in place.

    Parses `export KEY="VALUE"` lines, applies env_set/env_unset, preserves
    key order (new keys appended), and writes the file back.
    """
    script = (
        "import re, json\n"
        f"env_set = json.loads({json.dumps(json.dumps(env_set))})\n"
        f"env_unset = json.loads({json.dumps(json.dumps(env_unset))})\n"
        "env_file = '/etc/app_env'\n"
        "with open(env_file) as f:\n"
        "    lines = f.readlines()\n"
        "current = {}\n"
        "order = []\n"
        "for line in lines:\n"
        "    m = re.match(r'^export ([A-Z_][A-Z0-9_]*)=(.*)', line.rstrip())\n"
        "    if m:\n"
        "        if m.group(1) not in current: order.append(m.group(1))\n"
        "        current[m.group(1)] = m.group(2).strip('\\\"')\n"
        "for k, v in env_set.items():\n"
        "    if k not in current: order.append(k)\n"
        "    current[k] = v\n"
        "for k in env_unset:\n"
        "    current.pop(k, None)\n"
        "with open(env_file, 'w') as f:\n"
        "    for k in order:\n"
        "        if k in current:\n"
        "            f.write('export %s=\"%s\"\\n' % (k, current[k]))\n"
        "print('env updated')\n"
    )
    return ["python3", "-c", script]
