import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circle, boundsOf, corridor, csvField, distance, matches, summarize, fromPreset, dcDate, defaults, validDate, withinBoundary, decodePolyline } from '../src/domain.ts';
import { normalize } from '../worker/dc.ts';
import { normalizeOrs, normalizeMotis, normalizeTomTom, tripInput, route, isochrone } from '../worker/routing.ts';

const cityHall=[-77.031355,38.895010];
const referenceFixture={
  id:'test',point:cityHall,offense:'ROBBERY',method:'GUN',block:'Example block',
  reported:Date.parse('2025-08-04T00:01Z'),start:Date.parse('2025-08-03T06:15Z'),end:null,
};
const dates={...defaults(),from:'2025-08-03',to:'2025-08-03'};

test('distance and circle radius are in meters and the ring closes',()=>{
  assert.ok(Math.abs(distance([0,0],[0,1])-111195)<1);
  const ring=circle(cityHall,402.336).coordinates[0];
  assert.deepEqual(ring[0],ring.at(-1));
  assert.ok(ring.every(point=>Math.abs(distance(cityHall,point)-402.336)<0.001));
  assert.ok(boundsOf(ring)[0]<cityHall[0]);
});

test('route corridor covers segment interiors and end caps but keeps lines separate',()=>{
  const contains=corridor([
    [[-77.04,38.9],[-77.03,38.9],[-77.02,38.9]],
    [[-77.01,38.9],[-77.00,38.9]],
  ],100);
  assert.equal(contains([-77.03,38.9008]),true);
  assert.equal(contains([-77.0195,38.9]),true);
  assert.equal(contains([-77.015,38.9]),false);
  assert.equal(contains([-77.03,38.9012]),false);
});

test('isochrone membership respects holes and disjoint polygons',()=>{
  const square=(min,max)=>[[min,min],[min,max],[max,max],[max,min],[min,min]];
  const shape={type:'MultiPolygon',coordinates:[[square(0,4),square(1,3)],[square(5,8)]]};
  assert.equal(withinBoundary([2,2],shape),false);
  assert.equal(withinBoundary([3.5,3.5],shape),true);
  assert.equal(withinBoundary([7,6],shape),true);
  assert.equal(withinBoundary([4.5,4.5],shape),false);
});

test('time filters distinguish incident start and report date in Eastern time',()=>{
  assert.equal(dcDate(referenceFixture.reported),'2025-08-03');
  assert.equal(matches(referenceFixture,{...dates,weekday:'Sun',time:'evening',category:'violent',offenses:['ROBBERY'],methods:['GUN']}),true);
  assert.equal(matches(referenceFixture,{...dates,basis:'start',time:'evening'}),false);
  assert.equal(matches(referenceFixture,{...dates,basis:'start',time:'overnight'}),true);
  assert.equal(matches({...referenceFixture,start:null},{...dates,basis:'start'}),false);
  assert.equal(matches(referenceFixture,{...dates,category:'property'}),false);
  assert.equal(matches(referenceFixture,{...dates,methods:['KNIFE']}),false);
});

test('trend includes zero months and does not substitute report time',()=>{
  const trend=summarize([referenceFixture],{...dates,from:'2025-06-01',to:'2025-09-30'});
  assert.deepEqual(trend.months,{'2025-06':0,'2025-07':0,'2025-08':1,'2025-09':0});
  assert.equal(trend.categories.violent,1);
  assert.equal(trend.offenses.ROBBERY,1);
  assert.equal(fromPreset('30d','2024-03-01'),'2024-02-01');
  assert.equal(fromPreset('12m','2024-02-29'),'2023-02-28');
  assert.equal(validDate('2026-02-30'),false);
});

test('GIS normalization preserves explicit nulls, rejects bad locations, and identifies duplicate rows',()=>{
  const sample={geometry:{x:cityHall[0],y:cityHall[1]},attributes:{CCN:'01234567',OBJECTID:42,OFFENSE:'ROBBERY',METHOD:'GUN',REPORT_DAT:referenceFixture.reported,START_DATE:null}};
  const result=normalize(sample,2025);
  assert.equal(result.start,null);
  assert.equal(result.end,null);
  assert.equal(result.block,'Unknown');
  assert.equal(normalize({...sample,geometry:{x:0,y:0}},2025),null);
  assert.equal(normalize({...sample,attributes:{...sample.attributes,OBJECTID:43}},2025).id,result.id);
  assert.notEqual(normalize({...sample,attributes:{...sample.attributes,OFFENSE:'HOMICIDE'}},2025).id,result.id);
});

test('route normalization rejects malformed distances and preserves separate live transit legs',()=>{
  const line=[cityHall,[-77.022,38.9]];
  assert.equal(normalizeOrs([{geometry:{type:'LineString',coordinates:line},properties:{summary:{duration:180,distance:812}}}])[0].meters,812);
  assert.throws(()=>normalizeOrs([{geometry:{type:'LineString',coordinates:[]},properties:{summary:{duration:180,distance:812}}}]),/geometry/);
  assert.deepEqual(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'),[[-120.2,38.5],[-120.95,40.7],[-126.453,43.252]]);
  const [trip]=normalizeMotis([{duration:600,startTime:'2025-01-01',endTime:'2025-01-02',legs:[{mode:'SUBWAY',distance:null,legGeometry:{points:'_p~iF~ps|U_ulLnnqC'}}]}]);
  assert.ok(trip.meters>0);
  assert.equal(trip.lines.length,1);
  const [partial]=normalizeMotis([{duration:600,legs:[{mode:'BUS',distance:null}]}]);
  assert.equal(partial.meters,null);
  assert.deepEqual(partial.lines,[]);
});

test('routing validates service bounds and provides explicit unavailable states',async()=>{
  assert.throws(()=>tripInput({from:[0,0],to:cityHall,mode:'walk'}),/Washington/);
  assert.throws(()=>tripInput({from:cityHall,to:cityHall,mode:'plane'}),/travel mode/);
  await assert.rejects(()=>route(tripInput({from:cityHall,to:cityHall,mode:'traffic'}),{}),/Traffic-aware/);
  await assert.rejects(()=>isochrone({center:cityHall,mode:'walk',minutes:20},{}),/key/);
  assert.equal(csvField('=HYPERLINK("x")'),'"\'=HYPERLINK(""x"")"');
});

test('TomTom traffic response uses provider duration and leg path',()=>{
  const coordinates=[cityHall,[-77.023,38.9]];
  const [trip]=normalizeTomTom([{
    summary:{lengthInMeters:1400,travelDurationInSeconds:480},
    legs:[{path:{coordinates}}],
  }]);
  assert.deepEqual(trip.lines,[coordinates]);
  assert.equal(trip.seconds,480);
  assert.equal(trip.provider,'TomTom');
});

test('openrouteservice boundary requests a destination polygon in seconds',async t=>{
  const geometry=circle(cityHall,1300);
  const mock=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://api.openrouteservice.org/v2/isochrones/foot-walking');
    assert.equal(options.method,'POST');
    assert.deepEqual(JSON.parse(options.body),{locations:[cityHall],location_type:'destination',range:[1200],range_type:'time'});
    return Response.json({features:[{geometry}]});
  });
  const shape=await isochrone({center:cityHall,mode:'walk',minutes:20},{ORS_KEY:'fixture'});
  assert.deepEqual(shape,geometry);
  assert.equal(mock.mock.callCount(),1);
});
