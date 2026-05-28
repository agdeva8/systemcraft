/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg0: '#161922',
        bg1: '#1c1f2e',
        bg2: '#222639',
        bg3: '#282d40',
        line1: '#262b3d',
        line2: '#303650',
        line3: '#3d4459',
        ink1: '#f0f2f8',
        ink2: '#d4dcee',
        ink3: '#aab4d0',
        ink4: '#8088a8',
        accent: '#60a5fa',
        ok: '#34d399',
        warn: '#fbbf24',
        crit: '#f87171',
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
    },
  },
  plugins: [],
}