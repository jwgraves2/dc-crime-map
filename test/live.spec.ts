import { expect, test, type Page } from '@playwright/test';

async function address(page:Page, label:string, text:string, matched:RegExp) {
  const field=page.getByRole('combobox',{name:label});
  await field.fill(text);
  const result=page.getByRole('option',{name:matched});
  await expect(result).toBeVisible();
  await result.click();
  await expect(field).toHaveValue(matched);
}
async function loaded(page:Page) {
  await expect(page.getByText(/DC GIS checked/)).toBeVisible({timeout:25000});
}
test('official MAR, map layers, filters, incident details, CSV, and private sharing',async({page})=>{
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Crime near an address'})).toBeVisible();
  await address(page,'Find a DC street address','901 G St NW',/901 G STREET NW/);
  await loaded(page);
  await expect(page.getByText(/901 G STREET NW/).first()).toBeVisible();
  const total=page.locator('.metric.total strong');
  const all=Number((await total.innerText()).replaceAll(',',''));
  expect(all).toBeGreaterThan(0);
  await page.getByRole('button',{name:'Heatmap',exact:true}).click();
  await expect(page.getByRole('button',{name:'Heatmap',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.getByRole('button',{name:'Drop a pin'})).toBeEnabled({timeout:25000});
  await page.getByRole('button',{name:'Property',exact:true}).click();
  const property=Number((await total.innerText()).replaceAll(',',''));
  expect(property).toBeGreaterThan(0);
  expect(property).toBeLessThanOrEqual(all);
  await page.locator('tbody .text-button').first().click();
  await expect(page.getByLabel('Selected incident')).toContainText('Occurrence start');
  await expect(page.getByLabel('Selected incident')).toContainText('Reported to MPD');
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export CSV'}).click();
  expect((await download).suggestedFilename()).toBe('dc-crime-incidents.csv');
  await page.getByRole('button',{name:'Share filters'}).click();
  await page.getByRole('button',{name:'Copy link'}).click();
  const input=page.getByRole('textbox',{name:'Share link'});
  let link=new URL(await input.inputValue());
  expect(link.searchParams.get('category')).toBe('property');
  expect(link.searchParams.has('lon')).toBe(false);
  await page.getByRole('checkbox',{name:'Include the current map pin coordinates'}).check();
  await page.getByRole('button',{name:'Copy link'}).click();
  link=new URL(await input.inputValue());
  expect(link.searchParams.has('lon')).toBe(true);
  expect(link.href).not.toContain('G+STREET');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual((await page.viewportSize())!.width);
});

test('saved property persists, road routing and corridor are live, comparison loads matching address',async({page},info)=>{
  test.skip(info.project.name!=='desktop Chromium','Desktop runs the full live routing flow to conserve community API usage.');
  await page.goto('/');
  await loaded(page);
  await page.getByRole('button',{name:'Save place',exact:true}).click();
  await page.getByRole('button',{name:'Use current address'}).click();
  await page.getByRole('textbox',{name:'Custom name'}).fill('City hall test home');
  await page.getByRole('spinbutton',{name:'Monthly rent ($)'}).fill('2000');
  await page.getByRole('textbox',{name:'Personal notes'}).fill('Local-only test note');
  await page.getByRole('button',{name:'Save property',exact:true}).click();
  await expect(page.getByRole('heading',{name:'City hall test home'})).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'Saved places',exact:true}).click();
  await expect(page.getByText('Local-only test note')).toBeVisible();
  await page.getByRole('button',{name:'Add destination'}).click();
  await address(page,'Find a destination address','50 Massachusetts Ave NE',/50 MASSACHUSETTS AVENUE NE/);
  await page.getByRole('textbox',{name:'Custom name'}).fill('Union Station');
  await page.getByRole('button',{name:'Save destination',exact:true}).click();
  await page.getByRole('button',{name:'Set destination',exact:true}).click();
  await page.getByRole('button',{name:'Find route',exact:true}).click();
  await expect(page.locator('.route-summary')).toContainText(/FOSSGIS|openrouteservice/,{timeout:25000});
  await expect(page.getByRole('heading',{name:'Along the route'})).toBeVisible();
  await loaded(page);
  await page.getByRole('button',{name:'Compare',exact:true}).click();
  await expect(page.getByRole('heading',{name:'City hall test home'})).toBeVisible();
  await expect(page.locator('.comparison-property')).toContainText('$2,000.00');
  await expect(page.locator('.comparison-property')).toContainText('Monthly trend',{timeout:25000});
});

test('live API paginates annual layers and returns scheduled WMATA alternatives',async({request},info)=>{
  test.skip(info.project.name!=='desktop Chromium','Provider smoke tests run once.');
  const coverage=await request.get('/api/coverage');
  expect(coverage.ok()).toBeTruthy();
  expect(await coverage.json()).toContain(2008);
  const years=await coverage.json() as number[];
  const year=Math.max(...years.filter(y=>y<new Date().getUTCFullYear()));
  const query=new URLSearchParams({year:String(year),from:year+'-01-01',to:year+'-12-31',basis:'reported',bounds:'-77.10,38.83,-76.90,38.99'});
  const first=await request.get('/api/incidents?'+query);
  expect(first.ok()).toBeTruthy();
  const [one,next]=await first.json().then(data=>[data.rows,data.next]);
  expect(one.length).toBeGreaterThan(500);
  expect(next).toBeGreaterThan(0);
  query.set('cursor',String(next));
  const second=await request.get('/api/incidents?'+query);
  expect(second.ok()).toBeTruthy();
  const two=(await second.json()).rows as {id:string}[];
  const firstIds=new Set(one.map((row:{id:string})=>row.id));
  expect(two.some(row=>!firstIds.has(row.id))).toBeTruthy();
  const transit=await request.post('/api/route',{data:{mode:'transit',from:[-77.031355,38.89501],to:[-77.007565,38.897105]}});
  expect(transit.ok()).toBeTruthy();
  const trips=await transit.json();
  expect(trips.length).toBeGreaterThan(0);
  expect(trips[0].departure).toMatch(/T/);
  expect(trips[0].steps.join(' ')).toMatch(/subway|bus|tram|suburban/);
  expect(trips[0].lines.flat().length).toBeGreaterThan(10);
  expect(trips[0].lines[0][0][0]).toBeCloseTo(-77.031355,2);
  expect(trips[0].lines[0][0][1]).toBeCloseTo(38.89501,2);
  expect(trips[0].meters).toBeGreaterThan(500);
});
