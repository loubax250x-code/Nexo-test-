// usage: node evalweb.js <html file> <screenshot png>  -> JSON
const { chromium } = require('playwright');
const fs = require('fs'); const path = require('path');
const T = path.join(__dirname, 'three/package');
(async () => {
  const [file, shot] = process.argv.slice(2);
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 900, height: 650 } });
  const errors = []; const dialogs = [];
  p.on('dialog', async d => { dialogs.push(d.message()); try { await d.accept(); } catch(e){} });
  p.on('pageerror', e => errors.push(String(e.message)));
  await p.route('**/*', async r => {
    const u = r.request().url();
    if (u.startsWith('file:')) return r.continue();
    if (/three/i.test(u)) {
      let f = 'build/three.min.js';
      const m = u.match(/(examples\/jsm\/.*\.js)/); if (m) f = m[1];
      else if (/module/.test(u) || /\/three@[^/]*$|\/three$/.test(u) || /esm/.test(u)) f = 'build/three.module.js';
      if (fs.existsSync(path.join(T, f))) return r.fulfill({ path: path.join(T, f), contentType: 'application/javascript' });
    }
    return r.fulfill({ status: 404, body: '' });
  });
  const out = { errors, dialogs };
  try { await p.goto('file://' + path.resolve(file), { timeout: 10000 }); } catch (e) { errors.push('load: ' + e.message); }
  await p.waitForTimeout(1500);
  out.bodyText = (await p.evaluate(() => document.body ? document.body.innerText : '')).slice(0, 400);
  out.title = await p.title();
  out.h1 = await p.evaluate(() => { const h = document.querySelector('h1,h2,header'); return h ? h.innerText.trim() : ''; });
  out.visible = await p.evaluate(() => { let n=0; for (const e of document.querySelectorAll('body *')) { const r=e.getBoundingClientRect(); if (r.width>4&&r.height>4&&getComputedStyle(e).visibility!='hidden') n++; } return n; });
  out.hasCanvas = await p.evaluate(() => !!document.querySelector('canvas'));
  out.hasInput = await p.evaluate(() => !!document.querySelector('input[type=text],input:not([type]),textarea'));
  out.hasButton = await p.evaluate(() => !!document.querySelector('button,input[type=submit],input[type=button]'));
  await p.screenshot({ path: shot.replace('.png', '_avant.png') });
  if (out.hasInput) {
    const before = out.bodyText;
    const inp = p.locator('input[type=text],input:not([type]),textarea').first();
    try {
      await inp.fill('Salut, ça va ?', { timeout: 3000 });
      const btn = p.locator('button,input[type=submit],input[type=button]').first();
      if (await btn.count()) await btn.click({ timeout: 3000 }); else await inp.press('Enter');
    } catch (e) { errors.push('interaction: ' + e.message.split('\n')[0]); }
    await p.waitForTimeout(2500);
    const after = await p.evaluate(() => document.body.innerText);
    out.replyOk = (/oui,? je vais bien/i.test(after) && !/oui,? je vais bien/i.test(before)) || dialogs.some(m=>/oui,? je vais bien/i.test(m));
    out.msgShown = (after.split('Salut, ça va ?').length > before.split('Salut, ça va ?').length);
    out.afterText = after.slice(0, 400);
  }
  await p.screenshot({ path: shot });
  console.log(JSON.stringify(out));
  await b.close();
})();
