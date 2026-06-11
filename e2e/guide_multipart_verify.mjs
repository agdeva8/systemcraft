// Verify Guide for the multipart concept: boots blob_store/state2_cdn_cache,
// guide shows the multipart hands-on with s3 console commands.
import { chromium } from 'playwright'

const BASE = process.env.UI_URL || 'http://localhost:5174'
const browser = await chromium.launch()
const page = await browser.newPage()
const fail = (msg) => { console.error('FAIL:', msg); process.exitCode = 1 }

try {
  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.getByText('Multipart', { exact: false }).first().click()
  console.log('clicked multipart concept')
  await page.getByText('Launch Scenario', { exact: false }).click({ timeout: 20000 })
  console.log('launched')

  await page.waitForSelector('text=Your goal:', { timeout: 30000 })
  const body = await page.textContent('body')
  if (!body.includes('CDN + multipart upload')) fail('state name missing — got wrong state?')
  if (!body.includes('create-multipart-upload')) fail('multipart commands missing')
  if (!body.includes('list-parts')) fail('list-parts step missing')
  if (!body.includes('Stop proxying blob bytes')) fail('blob_store mission text missing')
  console.log('multipart guide content OK')

  // Step tracker should be on step 3 (state2)
  const stepActive = await page.getByText('CDN + multipart', { exact: false }).count()
  console.log('step label count:', stepActive)

  // Wait for boot to finish + terminals so we can confirm the s3 tab pairs with the guide
  await page.waitForSelector('text=metrics streaming', { timeout: 10000 }).catch(() => {})
  await page.screenshot({ path: '/tmp/guide_multipart.png' })
  console.log(process.exitCode ? 'RESULT: FAIL' : 'RESULT: PASS')
} catch (e) {
  console.error('ERROR:', e.message)
  await page.screenshot({ path: '/tmp/guide_multipart_fail.png' }).catch(() => {})
  process.exitCode = 1
} finally {
  await browser.close()
}
