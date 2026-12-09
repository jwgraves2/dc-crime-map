import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';

export type Point = [lng: number, lat: number];
export type Bounds = [west: number, south: number, east: number, north: number];
export type Place = { label: string; point: Point };
export type SavedPlace = Place & { id: string; name: string; rent?: number; listing?: string; notes?: string };
export type Incident = {
  id: string; point: Point; offense: string; method: string; block: string;
  reported: number | null; start: number | null; end: number | null;
};
export type Basis = 'reported' | 'start';
export type Filters = {
  from: string; to: string; radius: number; basis: Basis; category: string;
  offenses: string[]; methods: string[]; weekday: string; time: string;
};
export type Mode = 'walk' | 'bike' | 'drive' | 'traffic' | 'transit';
export type Trip = {
  meters: number | null; seconds: number; lines: Point[][]; provider: string;
  departure?: string; arrival?: string; steps?: string[];
};
export type Station = Place;
export type Boundary = Polygon | MultiPolygon;
export type Neighborhoods = FeatureCollection<Boundary,{id:string;name:string;group:'health'|'business'}>;
export const DC_ZONE = 'America/New_York';
export const EARLIEST = '2008-01-01';
export const OFFENSES = [
  'ARSON', 'ASSAULT W/DANGEROUS WEAPON', 'BURGLARY', 'HOMICIDE', 'MOTOR VEHICLE THEFT',
  'ROBBERY', 'SEX ABUSE', 'THEFT F/AUTO', 'THEFT/OTHER',
];
const violent = new Set(['ASSAULT W/DANGEROUS WEAPON', 'HOMICIDE', 'ROBBERY', 'SEX ABUSE']);
const property = new Set(OFFENSES.filter(offense => !violent.has(offense)));
export const categoryOf = (offense: string) => violent.has(offense) ? 'violent' : property.has(offense) ? 'property' : 'other';
export const modeLabels: Record<Mode,string> = { walk:'Walking', bike:'Cycling', drive:'Driving', traffic:'Driving with traffic', transit:'Metro / bus' };
export const MODES = Object.keys(modeLabels) as Mode[];
export const FEET_PER_METER = 1 / 0.3048;
const EARTH = 6371008.8;
const rad = Math.PI / 180;

export function distance(a: Point, b: Point) {
  const dLat = (b[1]-a[1])*rad;
  const dLng = (b[0]-a[0])*rad;
  const h = Math.sin(dLat/2)**2 + Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(dLng/2)**2;
  return 2*EARTH*Math.asin(Math.min(1,Math.sqrt(h)));
}

export function circle(center: Point, meters: number): Polygon {
  const [lon, lat] = center.map(value => value*rad);
  const angle = meters/EARTH;
  const points = Array.from({length:96}, (_, index): Point => {
    const bearing = 2*Math.PI*index/96;
    const y = Math.asin(Math.sin(lat)*Math.cos(angle)+Math.cos(lat)*Math.sin(angle)*Math.cos(bearing));
    const x = lon+Math.atan2(Math.sin(bearing)*Math.sin(angle)*Math.cos(lat),Math.cos(angle)-Math.sin(lat)*Math.sin(y));
    return [x/rad,y/rad];
  });
  return {type:'Polygon', coordinates:[[...points,points[0]]]};
}

export function boundsOf(points: number[][], pad = 0): Bounds {
  let west=Infinity, south=Infinity, east=-Infinity, north=-Infinity;
  for (const [x,y] of points) {
    west=Math.min(west,x); south=Math.min(south,y); east=Math.max(east,x); north=Math.max(north,y);
  }
  const dy=pad/(EARTH*rad);
  const dx=dy/Math.cos(Math.max(Math.abs(south),Math.abs(north))*rad);
  return [west-dx,south-dy,east+dx,north+dy];
}

export function boundaryPoints(boundary: Boundary) {
  return boundary.type==='Polygon' ? boundary.coordinates.flat() : boundary.coordinates.flat(2);
}

function insideRing([x,y]: Point, ring: number[][]) {
  let inside = false;
  for (let i=0,j=ring.length-1; i<ring.length; j=i++) {
    const [a,b] = ring[i], [c,d] = ring[j];
    if ((b>y)!==(d>y) && x < (c-a)*(y-b)/(d-b)+a) inside=!inside;
  }
  return inside;
}

export function withinBoundary(point: Point, shape: Boundary) {
  const polygons = shape.type==='Polygon' ? [shape.coordinates] : shape.coordinates;
  return polygons.some(([outer,...holes]) => insideRing(point,outer) && !holes.some(hole => insideRing(point,hole)));
}

export function corridor(lines: Point[][], width: number) {
  const segments = lines.flatMap(line => line.slice(1).map((end,index) => {
    const start=line[index];
    const scaleX=EARTH*rad*Math.cos((start[1]+end[1])*rad/2);
    const scaleY=EARTH*rad;
    const dx=(end[0]-start[0])*scaleX, dy=(end[1]-start[1])*scaleY;
    return { start, dx, dy, scaleX, scaleY, length: dx*dx+dy*dy, bounds:boundsOf([start,end],width) };
  }));
  return ([lon,lat]: Point) => segments.some(({start,dx,dy,scaleX,scaleY,length,bounds}) => {
    if (lon<bounds[0] || lat<bounds[1] || lon>bounds[2] || lat>bounds[3]) return false;
    const x=(lon-start[0])*scaleX, y=(lat-start[1])*scaleY;
    const t=length ? Math.max(0,Math.min(1,(x*dx+y*dy)/length)) : 0;
    return (x-t*dx)**2+(y-t*dy)**2<=width**2;
  });
}

const dayFormat = new Intl.DateTimeFormat('en-CA',{timeZone:DC_ZONE,year:'numeric',month:'2-digit',day:'2-digit'});
const timeFormat = new Intl.DateTimeFormat('en-US',{timeZone:DC_ZONE,weekday:'short',hour:'numeric',hourCycle:'h23'});
const stampFormat = new Intl.DateTimeFormat('en-US',{timeZone:DC_ZONE,dateStyle:'medium',timeStyle:'short'});
export const dcDate = (value = Date.now()) => dayFormat.format(value);
export const stamp = (value: number | null) => value===null ? 'Unknown' : stampFormat.format(value);
const isoDay = (value: Date) => value.toISOString().slice(0,10);
export function nextDay(value: string) {
  const date = new Date(value+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()+1);
  return isoDay(date);
}
export function fromPreset(preset: string, to = dcDate()) {
  const date = new Date(to+'T00:00:00Z');
  if (preset==='30d' || preset==='90d') {
    date.setUTCDate(date.getUTCDate()-(Number.parseInt(preset)-1));
  } else {
    const day=date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth()-Number.parseInt(preset));
    const lastDay=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
    date.setUTCDate(Math.min(day,lastDay));
  }
  return isoDay(date);
}
export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && isoDay(date)===value;
}
export const defaults = (): Filters => ({
  from:fromPreset('12m'),to:dcDate(),radius:1320,basis:'reported',category:'',
  offenses:[],methods:[],weekday:'',time:'',
});
const timeOf = (hour: number) => hour<6 ? 'overnight' : hour<12 ? 'morning' : hour<18 ? 'afternoon' : 'evening';
export function matches(incident: Incident, filters: Filters) {
  const value=incident[filters.basis];
  if (value===null) return false;
  const day=dcDate(value);
  if(day<filters.from || day>filters.to) return false;
  if(filters.category && categoryOf(incident.offense)!==filters.category) return false;
  if(filters.offenses.length && !filters.offenses.includes(incident.offense)) return false;
  if(filters.methods.length && !filters.methods.includes(incident.method)) return false;
  if(filters.weekday || filters.time) {
    const parts=timeFormat.formatToParts(value);
    if(filters.weekday && parts.find(part=>part.type==='weekday')?.value!==filters.weekday) return false;
    if(filters.time && timeOf(Number(parts.find(part=>part.type==='hour')?.value))!==filters.time) return false;
  }
  return true;
}
export function summarize(incidents: Incident[], filters: Filters) {
  const categories = {violent:0,property:0,other:0};
  const offenses: Record<string,number> = Object.create(null);
  const months: Record<string,number> = {};
  if (validDate(filters.from) && validDate(filters.to) && filters.from>=EARLIEST && filters.to<=dcDate()) {
    const month = new Date(filters.from.slice(0,7)+'-01T00:00:00Z');
    while (isoDay(month).slice(0,7)<=filters.to.slice(0,7)) {
      months[isoDay(month).slice(0,7)]=0;
      month.setUTCMonth(month.getUTCMonth()+1);
    }
  }
  for (const incident of incidents) {
    categories[categoryOf(incident.offense)]++;
    offenses[incident.offense]=(offenses[incident.offense]??0)+1;
    const date=incident[filters.basis];
    if (date!==null) {
      const key=dcDate(date).slice(0,7);
      months[key]=(months[key]??0)+1;
    }
  }
  return {categories,offenses,months};
}
export function csvField(value: unknown) {
  let cell=String(value??'');
  if(typeof value==='string' && /^[\s]*[=+\-@\t\r]/.test(cell)) cell="'"+cell;
  return '"'+cell.replaceAll('"','""')+'"';
}
export function decodePolyline(value: string, precision = 5): Point[] {
  if (typeof value!=='string') throw new Error('Routing returned an invalid line.');
  const points: Point[]=[];
  let index=0, lat=0, lon=0;
  function delta() {
    let shift=0, result=0, byte:number;
    do {
      byte=value.charCodeAt(index++)-63;
      if(!Number.isFinite(byte) || byte<0 || byte>63 || shift>30) throw new Error('Routing returned an invalid line.');
      result|=(byte&31)<<shift;
      shift+=5;
    } while(byte>=32);
    return result&1 ? ~(result>>1) : result>>1;
  }
  while(index<value.length) {
    lat+=delta(); lon+=delta(); points.push([lon/10**precision,lat/10**precision]);
  }
  return points;
}
