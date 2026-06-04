/**
 * Shared test constants, selectors, and configuration for all e2e specs.
 */

export const CONFIG = {
  BACKEND_URL: process.env.BACKEND_URL || 'http://localhost:8000',
  FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:5173',
  BOOT_TIMEOUT_MS: 120_000,
  METRICS_POLL_MS: 2000,
  TERMINAL_WAIT_MS: 8000,
  LOGS_WAIT_MS: 2000,
};

export const SCENARIOS = {
  URL_SHORTENER: {
    id: 'url_shortener',
    bootState: 'state0_baseline',
    concept: 'cache-aside',
    conceptLabel: 'Cache-Aside',
  },
  STREAM_PROC: {
    id: 'stream_proc',
    bootState: 'state0_baseline',
    concept: 'kafka-partitions',
    conceptLabel: 'Kafka Partitions',
  },
};

export const SELECTORS = {
  // Landing page
  LANDING_TITLE: 'text=SystemCraft',
  CONCEPT_LINK: (label) => `text=${label}`,

  // Session UI
  LIVE_CONSOLE_TAB: '.dv-tab:has-text("Live Console")',
  LIVE_CONSOLE_SPAN: 'span:has-text("①")',
  MISSION_BANNER: 'text=Mission',
  METRICS_PANEL: 'text=P99 LATENCY',

  // Terminal inner tabs
  POSTGRES_TAB: 'button:has-text("postgres"):not(:has-text("app"))',
  APP_SHELL_TAB: 'button:has-text("app shell")',
  APP_LOGS_TAB: 'button:has-text("app logs")',

  // Logs panel
  GREP_INPUT: 'input[placeholder*="grep"]',
  PAUSE_BUTTON: 'button[title="Pause"]',
  RESUME_BUTTON: 'button[title="Resume"]',
  PAUSE_ICON: 'svg[data-testid="PauseIcon"]',
  PLAY_ICON: 'svg[data-testid="PlayArrowIcon"]',

  // Logs toggle labels
  REGEX_LABEL: 'span:text(".*")',
  CASE_LABEL: 'span:text("Aa")',

  // Traffic control
  START_BUTTON: 'button:has-text("▶ start")',
  STOP_BUTTON: 'button:has-text("■ stop")',
  TRAFFIC_SLIDER: 'input[type="range"]',

  // Code editor
  CODE_EDITOR: 'text=cache.py',
  NEXT_BUTTON: 'button:has-text("Next")',

  // Architecture diagram
  DIAGRAM_NODE: '[class*="react-flow"]',

  // Socratic tutor
  TUTOR_PANEL: 'text=Socratic',
  CHAT_INPUT: 'input[placeholder*="message"], textarea[placeholder*="message"]',

  // Sessions management
  SESSIONS_BUTTON: 'text=Sessions',

  // Scorecard
  SCORECARD: 'text=Scorecard',
};

export const METRIC_LABELS = [
  'P99 LATENCY',
  'ERROR RATE',
  'DB CONN',
  'CACHE HIT',
  'DB CPU',
];

/**
 * Patterns to filter from console errors — these are not application bugs.
 */
export const IGNORED_CONSOLE_PATTERNS = [
  /favicon/i,
  /sourcemap/i,
  /chrome-extension/i,
  /ERR_BLOCKED_BY_CLIENT/i,
  /net::ERR_/i,
];
