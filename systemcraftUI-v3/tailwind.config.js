/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg0: 'var(--bg)',
        bg1: 'var(--surface)',
        bg2: 'var(--surface-2)',
        bg3: 'var(--surface-3)',
        line1: 'var(--border)',
        line2: 'var(--border-2)',
        line3: 'var(--border-strong)',
        ink1: 'var(--ink)',
        ink2: 'var(--ink-2)',
        ink3: 'var(--ink-3)',
        ink4: 'var(--ink-4)',
        accent: 'var(--accent)',
        surface: 'var(--surface)',
        accentSoft: 'var(--accent-soft)',
        accentLine: 'var(--accent-line)',
        ok: 'var(--ok)',
        okSoft: 'var(--ok-soft)',
        warn: 'var(--warn)',
        warnSoft: 'var(--warn-soft)',
        crit: 'var(--crit)',
        critSoft: 'var(--crit-soft)',
      },
      fontFamily: {
        sans: ['"Schibsted Grotesk"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
    },
  },
  plugins: [],
}