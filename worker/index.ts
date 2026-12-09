import { DurableObject } from 'cloudflare:workers';
import { address, ApiError, incidents, layers, stations } from './dc';
import { isRoad, isochrone, route, tripInput, type RoutingEnv } from './routing';

interface Env extends RoutingEnv {
  ASSETS: Fetcher;
  PUBLIC_RATE: RateLimit;
  ROUTING_RATE: RateLimit;
  QUOTA: DurableObjectNamespace<RoutingQuota>;
}
const budgets = {
  transitous: {daily:150,minute:10},
  tomtom: {daily:25,minute:6},
  fossgis: {daily:100,minute:12},
  routes: {daily:1400,minute:25},
  boundaries: {daily:350,minute:12},
};
type Budget = keyof typeof budgets;

// The one shared counter protects upstream quotas across Cloudflare locations.
export class RoutingQuota extends DurableObject<Env> {
  take(provider: Budget): boolean {
    const sql=this.ctx.storage.sql;
    const now=Date.now(), day=Math.floor(now/86400000), minute=Math.floor(now/60000);
    const budget=budgets[provider];
    sql.exec('CREATE TABLE IF NOT EXISTS quota (provider TEXT PRIMARY KEY, day INTEGER, minute INTEGER, day_count INTEGER, minute_count INTEGER, last_ms INTEGER)');
    const row=sql.exec<{day:number;minute:number;day_count:number;minute_count:number;last_ms:number}>(
      'SELECT day,minute,day_count,minute_count,last_ms FROM quota WHERE provider=?',provider,
    ).toArray()[0];
    const dayCount=row?.day===day ? row.day_count : 0;
    const minuteCount=row?.minute===minute ? row.minute_count : 0;
    if(dayCount>=budget.daily || minuteCount>=budget.minute || (provider==='fossgis' && now-(row?.last_ms??0)<1050)) return false;
    sql.exec('INSERT OR REPLACE INTO quota VALUES (?, ?, ?, ?, ?, ?)',provider,day,minute,dayCount+1,minuteCount+1,now);
    return true;
  }
}

function json(data: unknown, status = 200, cache = 'no-store') {
  return Response.json(data,{status,headers:{
    'Cache-Control':cache,'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer',
  }});
}
async function bodyOf(request: Request) {
  if(!request.headers.get('Content-Type')?.startsWith('application/json')) throw new ApiError(415,'Send a JSON request.');
  if(!request.body) throw new ApiError(400,'Missing routing request.');
  const reader=request.body.getReader();
  const decoder=new TextDecoder();
  let text='', size=0;
  while(true) {
    const {value,done}=await reader.read();
    if(done) break;
    size+=value.byteLength;
    if(size>2048) {
      await reader.cancel();
      throw new ApiError(413,'The routing request is too large.');
    }
    text+=decoder.decode(value,{stream:true});
  }
  try {
    const body:unknown=JSON.parse(text+decoder.decode());
    if(!body || typeof body!=='object' || Array.isArray(body)) throw new Error();
    return body as Record<string,unknown>;
  } catch {
    throw new ApiError(400,'The routing request is invalid.');
  }
}

async function cached(request: Request, ctx: ExecutionContext, seconds: number, load: () => Promise<unknown>) {
  const cache=(caches as CacheStorage & {default:Cache}).default;
  const cacheUrl=new URL(request.url);
  cacheUrl.searchParams.set('_cache','v2');
  const key=new Request(cacheUrl,{method:'GET'});
  const hit=await cache.match(key);
  if(hit) return hit;
  const response=json(await load(),200,'public, max-age='+seconds);
  ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
  return response;
}

export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if(!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      const key=request.headers.get('CF-Connecting-IP')??'local';
      if(env.PUBLIC_RATE && !(await env.PUBLIC_RATE.limit({key})).success) throw new ApiError(429,'Too many requests. Try again in a minute.');
      const path=url.pathname.slice(5), p=url.searchParams;
      if(request.method==='GET') {
        if(path==='health') return json({ok:true,road:true,traffic:Boolean(env.TOMTOM_KEY),boundaries:Boolean(env.ORS_KEY),transit:env.TRANSITOUS==='true'});
        if(path==='coverage') return cached(request,ctx,1200,async()=>Object.keys(await layers()).map(Number).sort((a,b)=>a-b));
        if(path==='incidents') return cached(request,ctx,600,()=>incidents(p));
        if(path==='suggest' || path==='geocode') return json(await address(p,path==='suggest'));
        if(path==='stations') return cached(request,ctx,86400,stations);
      }
      if(request.method==='POST' && ['route','boundary'].includes(path)) {
        const origin=request.headers.get('Origin');
        if(origin && origin!==url.origin) throw new ApiError(403,'Open DC Crime Explorer to request a route.');
        const body=await bodyOf(request);
        const input=path==='route'?tripInput(body):null;
        const provider: Budget=path==='boundary'?'boundaries':input?.mode==='traffic'?'tomtom':
          input && isRoad(input.mode)?(env.ORS_KEY?'routes':'fossgis'):'transitous';
        const available=provider==='transitous'?env.TRANSITOUS==='true':provider==='tomtom'?Boolean(env.TOMTOM_KEY):
          provider==='fossgis'||Boolean(env.ORS_KEY);
        if(available) {
          if(env.ROUTING_RATE && !(await env.ROUTING_RATE.limit({key})).success) throw new ApiError(429,'Too many routing requests. Try again in a minute.');
          if(env.QUOTA && !(await env.QUOTA.getByName('global').take(provider))) throw new ApiError(429,'The routing service is busy or at its shared usage limit. Try again shortly.');
        }
        return json(input?await route(input,env):await isochrone(body,env));
      }
      return json({error:'API endpoint not found.'},404);
    } catch(error) {
      if(error instanceof ApiError) return json({error:error.message},error.status);
      console.error('Unexpected API error',url.pathname);
      return json({error:'The request could not be completed.'},500);
    }
  },
} satisfies ExportedHandler<Env>;
