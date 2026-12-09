import { dcDate, matches, type Bounds, type Filters, type Incident } from './domain';

export async function request<T>(path: string, args?: Record<string,string>, options?: RequestInit): Promise<T> {
  const response=await fetch('/api/'+path+(args?'?'+new URLSearchParams(args):''),options);
  const data=await response.json().catch(()=>null) as {error?:string} | null;
  if(!response.ok || data===null) throw new Error(data?.error??'The service could not be reached.');
  return data as T;
}
export const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  request<T>(path,undefined,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
type IncidentPage = {rows:Incident[]; next:number | null; retrievedAt:string; discarded:number};
export type Study = { rows:Incident[]; retrievedAt:string; years:number[]; discarded:number };

export async function study(bounds: Bounds, filters: Filters, area: (point: Incident['point'])=>boolean, signal?:AbortSignal): Promise<Study> {
  const first=Number(filters.from.slice(0,4));
  const last=Number((filters.basis==='reported'?filters.to:dcDate()).slice(0,4));
  const years=Array.from({length:last-first+1},(_,i)=>first+i);
  const found=new Map<string,Incident>();
  let discarded=0, retrievedAt='';
  // DC MPD has District coverage. Keep wide route and isochrone queries inside it.
  const w=Math.max(bounds[0],-77.17), s=Math.max(bounds[1],38.76);
  const e=Math.min(bounds[2],-76.83), n=Math.min(bounds[3],39.045);
  if(w>=e || s>=n)return {rows:[],retrievedAt:new Date().toISOString(),years,discarded:0};
  const rounded=[Math.floor(w*1e5),Math.floor(s*1e5),Math.ceil(e*1e5),Math.ceil(n*1e5)].map(v=>v/1e5).join(',');
  let nextYear=0;
  await Promise.all(Array.from({length:Math.min(3,years.length)},async()=>{
    while(nextYear<years.length) {
      const year=years[nextYear++];
      let cursor:number | null=0;
      while(cursor!==null) {
        const page:IncidentPage=await request('incidents',{bounds:rounded,year:String(year),from:filters.from,to:filters.to,basis:filters.basis,cursor:String(cursor)},{signal});
        if(!Array.isArray(page.rows) || (page.next!==null && !(page.next>cursor))) throw new Error('The incident feed returned incomplete pages.');
        discarded+=page.discarded;
        if(!retrievedAt || page.retrievedAt<retrievedAt) retrievedAt=page.retrievedAt;
        for(const incident of page.rows) {
          if(area(incident.point)) found.set(incident.id,incident);
        }
        cursor=page.next;
      }
    }
  }));
  return {rows:[...found.values()],retrievedAt,years,discarded};
}
export const filtered = (rows: Incident[], filters: Filters) => rows.filter(incident=>matches(incident,filters));
