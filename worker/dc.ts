import { dcDate, EARLIEST, nextDay, validDate, type Bounds, type Incident, type Point } from '../src/domain.ts';

const GIS = 'https://maps2.dcgis.dc.gov/dcgis/rest/services/';
const MPD = GIS + 'FEEDS/MPD/FeatureServer';
const MAR = GIS + 'DCGIS_APPS/DCGIS_MAR/GeocodeServer';
const STATIONS = GIS + 'DCGIS_DATA/Transportation_Rail_Bus_WebMercator/MapServer/51';
const pageSize = 1800;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status=status; }
}

export function point(value: unknown): Point {
  if (!Array.isArray(value) || value.length!==2 || value.some(n=>typeof n!=='number' || !Number.isFinite(n))
    || value[0]<-77.4 || value[0]>-76.65 || value[1]<38.65 || value[1]>39.15) {
    throw new ApiError(400,'Choose a location in the Washington, DC area.');
  }
  return value as Point;
}

export async function upstream<T>(url: string, name: string, init?: RequestInit): Promise<T> {
  try {
    const response=await fetch(url,{...init,signal:AbortSignal.timeout(14000)});
    if(response.status===429) throw new ApiError(429,name+' is at its usage limit. Try again later.');
    if(!response.ok) throw new Error(String(response.status));
    const data=await response.json() as T & { error?: unknown };
    if(data.error) throw new Error(JSON.stringify(data.error));
    return data;
  } catch (error) {
    if(error instanceof ApiError) throw error;
    throw new ApiError(502,name+' is temporarily unavailable. Try again shortly.');
  }
}

function dcQuery<T>(url: string, params: Record<string,string> = {}) {
  return upstream<T>(url+'?'+new URLSearchParams({f:'json',...params}),'DC GIS');
}

type Feature = {attributes?: Record<string,unknown>; geometry?: {x?: number; y?: number}};
type Features = {features?: Feature[]; exceededTransferLimit?: boolean};
function coordinates(feature: Feature): Point | null {
  const {x,y}=feature.geometry??{};
  if(typeof x!=='number' || typeof y!=='number' || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x+77)>1 || Math.abs(y-39)>1) return null;
  return [x,y];
}

export function normalize(feature: Feature, year: number): Incident | null {
  const a=feature.attributes;
  const point=coordinates(feature);
  if(!a || !point || !Number.isSafeInteger(a.OBJECTID)) return null;
  const date=(value: unknown) => typeof value==='number' && Number.isFinite(value) && value>0 ? value : null;
  const str=(value: unknown) => typeof value==='string' && value.trim() ? value.trim() : 'Unknown';
  const reported=date(a.REPORT_DAT), start=date(a.START_DATE), end=date(a.END_DATE);
  const offense=str(a.OFFENSE), method=str(a.METHOD), block=str(a.BLOCK), ccn=str(a.CCN);
  // Preserve distinct offenses on the same police report.
  const id=ccn!=='Unknown' ? JSON.stringify([ccn,offense,method,block,reported,start,end,point]) : year+'-'+a.OBJECTID;
  return {id,point,reported,start,end,offense,method,block};
}

let manifest: {until: number; years: Record<number,number>} | undefined;
let manifestRequest: Promise<Record<number,number>> | undefined;
export async function layers() {
  if(manifest && Date.now()<manifest.until) return manifest.years;
  manifestRequest??=dcQuery<{layers: {id:number;name:string}[]}>(MPD).then(data => {
    const years: Record<number,number>={};
    for(const layer of data.layers) {
      const match=/^Crime Incidents - (\d{4})$/.exec(layer.name);
      if(match && Number.isSafeInteger(layer.id)) years[Number(match[1])]=layer.id;
    }
    if(!Object.keys(years).length) throw new ApiError(502,'DC GIS returned an empty year catalog.');
    manifest={until:Date.now()+30*60_000,years};
    return years;
  }).finally(()=>{manifestRequest=undefined;});
  return manifestRequest;
}

export async function incidents(p: URLSearchParams) {
  const from=p.get('from')??'', to=p.get('to')??'', basis=p.get('basis');
  const year=Number(p.get('year'));
  const cursor=Number(p.get('cursor')??0);
  if(!validDate(from) || !validDate(to) || from<EARLIEST || to>dcDate() || to<from
    || !['reported','start'].includes(basis??'') || !Number.isSafeInteger(year)
    || year<Number(from.slice(0,4)) || year>Number((basis==='reported'?to:dcDate()).slice(0,4))
    || !Number.isSafeInteger(cursor) || cursor<0) throw new ApiError(400,'Choose a valid DC date range.');
  const values=p.get('bounds')?.split(',')??[];
  if(values.length!==4 || values.some(v=>!v.trim())) throw new ApiError(400,'Choose a valid study area.');
  const b=values.map(Number) as Bounds;
  point([b[0],b[1]]); point([b[2],b[3]]);
  if(b[0]>=b[2] || b[1]>=b[3]) throw new ApiError(400,'Choose a valid study area.');
  const layer=(await layers())[year];
  if(layer===undefined) throw new ApiError(502,'DC GIS is missing its '+year+' incident layer.');
  const field=basis==='reported'?'REPORT_DAT':'START_DATE';
  // The service interprets date literals in America/New_York and sends epoch milliseconds.
  const data=await dcQuery<Features>(MPD+'/'+layer+'/query',{
    where:field+" >= timestamp '"+from+" 00:00:00' AND "+field+" < timestamp '"+nextDay(to)+" 00:00:00' AND OBJECTID > "+cursor,
    geometry:b.join(','), geometryType:'esriGeometryEnvelope', spatialRel:'esriSpatialRelIntersects',
    inSR:'4326',outSR:'4326',returnGeometry:'true',
    outFields:'OBJECTID,CCN,OFFENSE,METHOD,START_DATE,END_DATE,REPORT_DAT,BLOCK',
    orderByFields:'OBJECTID ASC',resultRecordCount:String(pageSize),
  });
  if(!Array.isArray(data.features)) throw new ApiError(502,'DC GIS returned an incomplete incident response.');
  let last=cursor;
  for(const feature of data.features) {
    const id=Number(feature.attributes?.OBJECTID);
    if(!Number.isSafeInteger(id) || id<=last) throw new ApiError(502,'DC GIS returned inconsistent incident pagination.');
    last=id;
  }
  // Spatial queries can return underfilled pages, even without a transfer-limit flag.
  // A confirmed empty page is the only terminal condition.
  if(data.exceededTransferLimit===true && last===cursor) throw new ApiError(502,'DC GIS could not continue the incident query.');
  const rows=data.features.map(feature=>normalize(feature,year)).filter(row=>row!==null);
  return { rows,next:last===cursor?null:last,discarded:data.features.length-rows.length,retrievedAt:new Date().toISOString() };
}

export async function address(p: URLSearchParams, search: boolean) {
  const text=(p.get('q')??'').trim();
  const key=p.get('key')??'';
  if(text.length<3 || text.length>120 || key.length>300) throw new ApiError(400,'Enter a DC street address.');
  if(search) {
    const data=await dcQuery<{suggestions?: {text:string;magicKey:string;isCollection:boolean}[]}>(MAR+'/suggest',{text,maxSuggestions:'7'});
    if(!Array.isArray(data.suggestions)) throw new ApiError(502,'The DC address service returned no suggestion list.');
    return data.suggestions.filter(s=>!s.isCollection).map(s=>({label:s.text,key:s.magicKey}));
  }
  const data=await dcQuery<{candidates?: {address:string; location:{x:number;y:number}; score:number}[]}>(MAR+'/findAddressCandidates',{
    SingleLine:text, outSR:'4326', maxLocations:'5',...(key?{magicKey:key}:{}),
  });
  if(!Array.isArray(data.candidates)) throw new ApiError(502,'The DC address service returned no candidate list.');
  return data.candidates.filter(c=>c.score>=85).map(({address,location})=>({label:address,point:point([location.x,location.y])}));
}

export async function stations() {
  const data=await dcQuery<Features>(STATIONS+'/query',{where:'1=1',outFields:'NAME',outSR:'4326',returnGeometry:'true'});
  if(!Array.isArray(data.features) || data.exceededTransferLimit) throw new ApiError(502,'DC GIS returned an incomplete Metro station list.');
  return data.features.flatMap(feature=>{
    const point=coordinates(feature), label=feature.attributes?.NAME;
    return point && typeof label==='string' ? [{label,point}] : [];
  });
}
