import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';

const origin='http://127.0.0.1:15173';
const films=await (await fetch(origin+'/api/campaigns')).json();
const film=films.find(f=>f.settlement?.status===1 && BigInt(f.raisedWei)>0n);
assert(film,'Run check.mjs first to create QA campaigns.');
const browser=await playwright.launch({args:chromium.args.filter(a=>a!=='--disable-web-security'),executablePath:await chromium.executablePath(),headless:true});
try {
  const page=await browser.newPage({viewport:{width:390,height:1000},locale:'ru-RU'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/cover.svg',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>'}));
  await page.goto(origin+'/?campaign='+film.id);
  await page.getByRole('heading',{name:'Получение средств и возвраты',exact:true}).waitFor();
  const jump=page.getByRole('link',{name:'Выплаты и возвраты',exact:true});
  await jump.focus();await page.keyboard.press('Enter');assert.equal(new URL(page.url()).hash,'#settlement');
  const visited=new Set();
  for(let i=0;i<100;i++){
    await page.keyboard.press('Tab');
    const item=await page.evaluate(()=>{const el=document.activeElement;return {tag:el.tagName,type:el.type,label:el.labels?.[0]?.textContent??el.textContent,outline:getComputedStyle(el).outlineWidth};});
    if(item.tag==='INPUT' && item.type==='file'){assert.notEqual(item.outline,'0px');visited.add('file');}
    if(item.tag==='SUMMARY'){assert.notEqual(item.outline,'0px');visited.add('rules');break;}
  }
  assert(visited.has('file'));assert(visited.has('rules'));
  const rules=page.locator('#settlement-rules');assert.equal(await rules.getAttribute('open'),'');
  await page.keyboard.press('Enter');assert.equal(await rules.getAttribute('open'),null);
  await page.keyboard.press('Enter');assert.equal(await rules.getAttribute('open'),'');
  for(const width of [390,1440]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);}
  await page.route('**/api/campaigns/'+film.id,async route=>{
    const response=await route.fetch(),body=await response.json();
    for(const key of ['settlement','releasedWei','withdrawnWei','futureWei','refundPoolWei','totalRefundedWei','history'])delete body[key];
    await route.fulfill({response,json:body});
  });
  await page.getByRole('button',{name:'Обновить',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'API не вернул settlement-данные'}).waitFor();
  assert.equal(await page.getByText('Данные недоступны',{exact:true}).count(),7);
  assert.equal(await page.getByRole('button',{name:/Завершить сбор|Представить результат|Возразить|Принять этап|Вывести начисленное|Получить возврат/}).count(),0);
  assert.deepEqual(errors,[]);
  const result={testedAt:new Date().toISOString(),checks:['Keyboard Enter follows settlement jump link','Tab reaches local file verifier and rules summary with visible focus','Enter collapses and expands rules','No overflow at 390/1440 px','Missing settlement shows diagnosis, seven unknown financial values are not rendered as zero, no transaction controls','No uncaught JavaScript errors']};
  await writeFile('/evidence/accessibility-results.json',JSON.stringify(result,null,2)+'\n');
  console.log('PASS: keyboard focus, anchors, verifier, rules, mobile/desktop, missing settlement diagnostics');
} finally {await browser.close();}
