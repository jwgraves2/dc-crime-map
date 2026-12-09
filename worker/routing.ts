import { decodePolyline, distance, type Boundary, type Mode, type Point, type Trip } from '../src/domain.ts';
import { ApiError, point, upstream } from './dc.ts';

const profiles={walk:'foot-walking',bike:'cycling-regular',drive:'driving-car'} as const;
export type RoadMode = keyof typeof profiles;
export type RoutingEnv = { ORS_KEY?: string; TOMTOM_KEY?: string; TRANSITOUS?: string };
export const isRoad = (value: string): value is RoadMode => Object.hasOwn(profiles,value);
const clientAgent='DC Crime Explorer/1.0 (https://github.com/jwgraves2/dc-crime-map/issues)';
const ors='https://api.openrouteservice.org/v2/';

function line(value: unknown): Point[] {
  if(!Array.isArray(value) || value.length<2 || value.some(p=>!Array.isArray(p) || p.length<2 || !p.slice(0,2).every(Number.isFinite))) {
    throw new ApiError(502,'The routing service returned incomplete geometry.');
  }
  return value.map(p=>[p[0],p[1]]);
}
function measure(value: unknown) {
  if (typeof value!=='number' || !Number.isFinite(value) || value<0) throw new ApiError(502,'The routing service returned incomplete measurements.');
  return value;
}

type OrsFeature = { geometry:{type:string;coordinates:unknown}; properties:{summary:{distance:number;duration:number}} };
export function normalizeOrs(features: OrsFeature[]): Trip[] {
  return features.map(feature=>({
    meters:measure(feature.properties?.summary?.distance),seconds:measure(feature.properties?.summary?.duration),
    lines:[line(feature.geometry?.coordinates)],provider:'openrouteservice',
  }));
}

const finiteDistance=(value:number)=>Number.isFinite(value)?value:null;

type Leg = {distance?:number; mode:string; routeShortName?:string; from?:{name?:string}; to?:{name?:string}; legGeometry?:{points?:string}};
type Itinerary = {duration:number; startTime:string; endTime:string; legs:Leg[]};
export function normalizeMotis(itineraries: Itinerary[]): Trip[] {
  return itineraries.filter(i=>Array.isArray(i.legs) && i.legs.length>0).map(i=>{
    const lines=i.legs.map(leg=>{
      const encoded=leg.legGeometry?.points;
      if(!encoded) return [];
      return decodePolyline(encoded,6);
    });
    // A time estimate can be valid even when a transit leg has no geometry.
    const complete=i.legs.every((leg,index)=>lines[index].length>1 || leg.distance===0);
    return {
      meters:finiteDistance(i.legs.reduce((total,leg,index)=>{
        if(leg.distance!==undefined && leg.distance!==null) return total+measure(leg.distance);
        const points=lines[index];
        if(points.length<2) return Number.NaN;
        return total+points.slice(1).reduce((length,end,j)=>length+distance(points[j],end),0);
      },0)), seconds:measure(i.duration),
      lines:complete?lines.filter(l=>l.length>1):[], provider:'Transitous',
      departure:i.startTime, arrival:i.endTime,
      steps:i.legs.map(leg=>[leg.mode.toLowerCase(),leg.routeShortName,leg.from?.name && leg.to?.name ? leg.from.name+' to '+leg.to.name : ''].filter(Boolean).join(' · ')),
    };
  });
}

export function tripInput(body: Record<string,unknown>) {
  const from=point(body.from), to=point(body.to);
  if(distance(from,to)>45000) throw new ApiError(400,'Routes are limited to the DC area.');
  const modes: Mode[]=['walk','bike','drive','traffic','transit'];
  if(typeof body.mode!=='string' || !modes.includes(body.mode as Mode)) throw new ApiError(400,'Choose a travel mode.');
  const time=body.time;
  if(time!==undefined && (typeof time!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(time)
    || !Number.isFinite(Date.parse(time)) || Math.abs(Date.parse(time)-Date.now())>31*86400000)) {
    throw new ApiError(400,'Choose a transit time within 31 days.');
  }
  return {from,to,mode:body.mode as Mode,time,arrive:body.arrive===true};
}

function orsRequest<T>(path: string,key: string,body: unknown) {
  return upstream<T>(ors+path,'openrouteservice',{
    method:'POST',headers:{Authorization:key,'Content-Type':'application/json'},body:JSON.stringify(body),
  });
}


type TomTomTrip = {
  summary:{lengthInMeters:number;travelDurationInSeconds:number;departureDateTime?:string;arrivalDateTime?:string};
  legs?: {path?:{coordinates:unknown}}[];
};
export function normalizeTomTom(routes:TomTomTrip[]):Trip[] {
  return routes.map(route=>({
    meters:measure(route.summary?.lengthInMeters), seconds:measure(route.summary?.travelDurationInSeconds),
    lines:route.legs?.map(leg=>line(leg.path?.coordinates))??[], provider:'TomTom',
    departure:route.summary.departureDateTime, arrival:route.summary.arrivalDateTime,
  }));
}

async function trafficRoute(from:Point,to:Point,key:string) {
  const geoPoint=(coordinates:Point)=>({type:'Point',coordinates});
  const data=await upstream<{routes?:TomTomTrip[]}>('https://api.tomtom.com/maps/orbis/routing/routes/calculate','TomTom',{
    method:'POST',headers:{
      'Content-Type':'application/json','TomTom-Api-Version':'3','TomTom-Api-Key':key,
      Attributes:'routes.summary,routes.legs.path',
    },
    body:JSON.stringify({
      routePlanningLocations:{origin:geoPoint(from),destination:geoPoint(to)},
      traffic:'live',maxPathAlternativeRoutes:2,
    }),
  });
  if(!Array.isArray(data.routes))throw new ApiError(502,'TomTom returned no route list.');
  return normalizeTomTom(data.routes);
}

export async function route(input: ReturnType<typeof tripInput>, env: RoutingEnv) {
  const {from,to,mode,time,arrive}=input;
  if(mode==='traffic') {
    if(!env.TOMTOM_KEY) throw new ApiError(503,'Traffic-aware driving needs a TomTom key. Standard driving routes are available.');
    return trafficRoute(from,to,env.TOMTOM_KEY);
  }
  if(distance(from,to)<2) return [{meters:0,seconds:0,lines:[],provider:'Same location'}] satisfies Trip[];
  if(isRoad(mode) && env.ORS_KEY) {
    const data=await orsRequest<{features?:OrsFeature[]}>('directions/'+profiles[mode]+'/geojson',env.ORS_KEY,{
      coordinates:[from,to],instructions:false,alternative_routes:{target_count:2,weight_factor:1.6,share_factor:0.6},
    });
    if(!Array.isArray(data.features)) throw new ApiError(502,'openrouteservice returned no route list.');
    return normalizeOrs(data.features);
  }
  if(isRoad(mode)) {
    const profile={walk:'foot',bike:'bike',drive:'car'}[mode];
    const endpoint='https://routing.openstreetmap.de/routed-'+profile+'/route/v1/driving/'+from.join(',')+';'+to.join(',');
    const data=await upstream<{code:string;routes?:{distance:number;duration:number;geometry:{coordinates:unknown}}[]}>(
      endpoint+'?steps=false&alternatives=2&overview=full&geometries=geojson','FOSSGIS routing',
      {headers:{'User-Agent':clientAgent,'Referer':'https://github.com/jwgraves2/dc-crime-map'}},
    );
    if(data.code==='NoRoute') return [];
    if(data.code!=='Ok' || !Array.isArray(data.routes)) throw new ApiError(502,'FOSSGIS returned no route list.');
    return data.routes.map(trip=>({
      meters:measure(trip.distance),seconds:measure(trip.duration),lines:[line(trip.geometry?.coordinates)],provider:'FOSSGIS · OpenStreetMap',
    }));
  }
  if(env.TRANSITOUS!=='true') throw new ApiError(503,'Routing is temporarily unavailable.');
  const query=new URLSearchParams({
    fromPlace:[from[1],from[0]].join(','),toPlace:[to[1],to[0]].join(','),
    transitModes:'SUBWAY,SUBURBAN,BUS,TRAM',
    directModes:'',
    maxDirectTime:'180',useRoutedTransfers:'true',
  });
  if(mode==='transit' && time) {query.set('time',time); query.set('arriveBy',String(arrive));}
  const data=await upstream<{itineraries?:Itinerary[]; direct?:Itinerary[]}>('https://api.transitous.org/api/v6/plan?'+query,'Transitous',{
    headers:{'User-Agent':clientAgent},
  });
  const itineraries=data.itineraries;
  if(!Array.isArray(itineraries)) throw new ApiError(502,'Transitous returned no itinerary list.');
  return normalizeMotis(itineraries);
}

export async function isochrone(body: Record<string,unknown>, env: RoutingEnv) {
  if(!env.ORS_KEY) throw new ApiError(503,'Travel-time boundaries need an openrouteservice key. Route and corridor tools are available separately.');
  const center=point(body.center), mode=body.mode, minutes=body.minutes;
  if(typeof mode!=='string' || !isRoad(mode) || typeof minutes!=='number' || ![10,15,20,30,45,60].includes(minutes)) throw new ApiError(400,'Choose a road travel mode and boundary duration.');
  const data=await orsRequest<{features?: {geometry:Boundary}[]}>('isochrones/'+profiles[mode],env.ORS_KEY,{
    locations:[center],location_type:'destination',range:[minutes*60],range_type:'time',
  });
  const boundary=data.features?.[0]?.geometry;
  if(!boundary || !['Polygon','MultiPolygon'].includes(boundary.type) || !boundary.coordinates.length) throw new ApiError(502,'openrouteservice returned no travel-time boundary.');
  return boundary;
}
