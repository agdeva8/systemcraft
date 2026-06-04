const { chromium } = require('playwright');

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  
  await page.goto('http://localhost:5173/concept/cache-aside', { timeout: 15000 });
  
  // Wait for the START/STOP button to appear
  await page.waitForSelector('button:has-text("start"), button:has-text("stop")', { timeout: 15000 });
  
  const btn = await page.$('button:has-text("start"), button:has-text("stop")');
  const box = await btn.boundingBox();
  console.log("Button bounding box:", box);
  
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  
  const elHandle = await page.evaluateHandle(({x, y}) => {
    const el = document.elementFromPoint(x, y);
    return {
      tagName: el ? el.tagName : null,
      className: el ? el.className : null,
      id: el ? el.id : null,
      textContent: el ? el.textContent.trim().substring(0, 50) : null,
      html: el ? el.outerHTML : null
    };
  }, {x, y});
  
  console.log("Element at button position:", await elHandle.jsonValue());
  
  await browser.close();
}

main().catch(console.error);
