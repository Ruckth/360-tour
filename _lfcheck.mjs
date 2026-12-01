import { chromium } from 'playwright';
const f = process.argv[2], shots = process.argv[3];
const b = await chromium.launch(); const errs=[];
for (const w of [1240, 390]) {
  const p = await b.newPage({ viewport: { width: w, height: 900 } });
  p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type()==='error' && errs.push(m.text()));
  await p.goto('file://' + f);
  for (const c of ['saved','missing','closed']) {
    await p.click(`.tab[data-case=${c}]`);
    const n = +(await p.textContent('#count')).split('/')[1];
    let maxOver = 0;
    for (let k=0;k<n;k++){ const o = await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth); maxOver=Math.max(maxOver,o);
      if (w===1240 && (k===1||k===n-1)) await p.screenshot({path:`${shots}/${c}-${k+1}.png`, fullPage:false});
      await p.click('#next').catch(()=>{}); }
    console.log(w, c, 'steps', n, 'overflow', maxOver);
  }
}
console.log('errors', errs); await b.close();
