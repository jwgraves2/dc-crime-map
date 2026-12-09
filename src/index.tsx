import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { filtered, post, request, study, type Study } from './api';
import { AddressInput, Field, FilterPanel, titleCase } from './controls';
import {
  boundsOf, boundaryPoints, circle, corridor, dcDate, defaults, distance, EARLIEST, FEET_PER_METER, modeLabels,
  stamp, summarize, validDate, withinBoundary, type Boundary, type Filters, type Incident, type Mode,
  type Neighborhoods, type Place, type Point, type SavedPlace, type Trip,
} from './domain';
import { CrimeMap } from './map';
import { formatDistance, IncidentDetails, minutes, Results, Totals } from './results';
import { SavedList, useSaved } from './saved';
import { Comparison } from './compare';
import './styles.css';

const landmark:Place={label:'1350 PENNSYLVANIA AVENUE NW',point:[-77.031355163564,38.895010123449]};
const weekdays=['','Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const timeOptions=['','overnight','morning','afternoon','evening'];
const safePoint=([lon,lat]:Point)=>lon>-77.15 && lon<-76.86 && lat>38.79 && lat<39.02;
type Tab='Explore'|'Saved places'|'Commutes'|'Compare';
type Scope='radius'|'corridor'|'boundary'|'station'|'neighborhood';
type Health={road:boolean;transit:boolean;boundaries:boolean;traffic:boolean};
type RouteQuery={from:Point;to:Point;mode:Mode;time?:string;arrive?:boolean};
const tripKey=(query:RouteQuery)=>JSON.stringify(query);

function initial() {
  const params=new URLSearchParams(location.search);
  const filter=defaults();
  const f=params.get('from'), t=params.get('to');
  if(f && t && validDate(f) && validDate(t) && f>=EARLIEST && t<=dcDate() && f<=t){filter.from=f;filter.to=t;}
  const radius=Number(params.get('radius'));
  if(radius>=50 && radius<=26400)filter.radius=radius;
  if(params.get('basis')==='start')filter.basis='start';
  const category=params.get('category')??'';
  if(['violent','property','other'].includes(category))filter.category=category;
  filter.offenses=params.getAll('offense').slice(0,20).filter(value=>value.length<=80);
  filter.methods=params.getAll('method').slice(0,20).filter(value=>value.length<=60);
  const weekday=params.get('weekday')??'', time=params.get('time')??'';
  if(weekdays.includes(weekday))filter.weekday=weekday;
  if(timeOptions.includes(time))filter.time=time;
  const point:Point=[Number(params.get('lon')),Number(params.get('lat'))];
  return {filter,place:safePoint(point)?{point,label:'Shared map pin'}:landmark,neighborhood:params.get('neighborhood')??''};
}

function easternToIso(value:string) {
  if(!value) return undefined;
  const wall=Date.parse(value+'Z');
  if(!Number.isFinite(wall)) throw new Error('Enter a valid Eastern time.');
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let instant=wall;
  for(let i=0;i<3;i++) instant+=wall-Date.parse(format.format(instant).replace(' ','T')+'Z');
  if(format.format(instant).replace(' ','T')!==value) throw new Error('That local time does not exist in Eastern time.');
  return new Date(instant).toISOString();
}

function App() {
  const base=initial();
  const [tab,setTab]=createSignal<Tab>('Explore');
  const [place,setPlace]=createSignal<Place>(base.place);
  const [filters,setFilters]=createSignal<Filters>(base.filter);
  const [health,setHealth]=createSignal<Health>();
  const [scope,setScope]=createSignal<Scope>('radius');
  const [neighborhoods,setNeighborhoods]=createSignal<Neighborhoods>();
  const [neighborhoodId,setNeighborhoodId]=createSignal('');
  const [showNeighborhoods,setShowNeighborhoods]=createSignal(Boolean(base.neighborhood));
  const [neighborhoodFailure,setNeighborhoodFailure]=createSignal('');
  const neighborhood=createMemo(()=>neighborhoods()?.features.find(item=>item.properties.id===neighborhoodId()));
  async function loadNeighborhoods() {
    setNeighborhoodFailure('');
    try {
      const response=await fetch('/dc-neighborhoods.geojson');
      if(!response.ok)throw new Error();
      const data=await response.json() as Neighborhoods;
      if(data.type!=='FeatureCollection'||!data.features.length)throw new Error();
      setNeighborhoods(data);
      if(base.neighborhood && data.features.some(item=>item.properties.id===base.neighborhood)) selectNeighborhood(base.neighborhood);
    } catch {setNeighborhoodFailure('Neighborhood outlines could not load.');}
  }
  void loadNeighborhoods();
  function selectNeighborhood(id:string) {
    setNeighborhoodId(id);
    if(id) {
      setShowNeighborhoods(true);
      setScope('neighborhood');
    } else setScope('radius');
  }
  const [studyData,setStudyData]=createSignal<Study>();
  const [failure,setFailure]=createSignal('');
  const [retry,setRetry]=createSignal(0);
  const [loading,setLoading]=createSignal(true);
  const [active,setActive]=createSignal<Incident>();
  const [showShare,setShowShare]=createSignal(false);
  const [shareLocation,setShareLocation]=createSignal(false);
  const [shareStatus,setShareStatus]=createSignal('');
  const [shareValue,setShareValue]=createSignal('');
  const [destId,setDestId]=createSignal('');
  const [mode,setMode]=createSignal<Mode>('walk');
  const [travelTime,setTravelTime]=createSignal('');
  const [arrive,setArrive]=createSignal(false);
  const [boundaryMinutes,setBoundaryMinutes]=createSignal(20);
  const [width,setWidth]=createSignal(500);
  const [routes,setRoutes]=createSignal<Trip[]>([]);
  const [routeIndex,setRouteIndex]=createSignal(0);
  const [routeError,setRouteError]=createSignal('');
  const [routeBusy,setRouteBusy]=createSignal(false);
  const [compareAlternatives,setCompareAlternatives]=createSignal(false);
  const [alternativeCrime,setAlternativeCrime]=createSignal<{count?:number; offenses?:Record<string,number>;error?:string}[]>([]);
  const [iso,setIso]=createSignal<Boundary>();
  const [metro,setMetro]=createSignal<Place[]>([]);
  const [metroVisible,setMetroVisible]=createSignal(false);
  const [station,setStation]=createSignal<Place>();
  const [savePrefill,setSavePrefill]=createSignal(false);
  const [pinError,setPinError]=createSignal('');
  const saved=useSaved('properties');
  const destinations=useSaved('destinations');
  const routeCache=new Map<string,{trips:Trip[];expires:number}>();
  let routeController:AbortController|undefined;
  const destination=createMemo(()=>destinations.values().find(d=>d.id===destId()));
  const route=createMemo(()=>routes()[routeIndex()]);
  const getRoute=async(query:RouteQuery,signal?:AbortSignal)=>{
    const key=tripKey(query);
    const cached=routeCache.get(key);
    if(cached && cached.expires>Date.now())return cached.trips;
    const trips=await post<Trip[]>('route',query,signal);
    routeCache.set(key,{trips,expires:Date.now()+(['transit','traffic'].includes(query.mode)?90_000:20*60_000)});
    return trips;
  };

  void request<Health>('health').then(setHealth).catch(()=>{});
  // Presentation filters operate on one complete spatial result, without re-fetching.
  const basisFilters=createMemo(()=>({
    from:filters().from,to:filters().to,radius:filters().radius,basis:filters().basis,
  }),undefined,{equals:(a,b)=>a.from===b.from&&a.to===b.to&&a.radius===b.radius&&a.basis===b.basis});
  const radius=createMemo(()=>filters().radius);
  const area=createMemo(()=>{
    if(scope()==='boundary'||scope()==='neighborhood') {
      const shape=scope()==='neighborhood'?neighborhood()?.geometry:iso();
      return shape?{shape,bounds:boundsOf(boundaryPoints(shape)),test:(point:Point)=>withinBoundary(point,shape)}:undefined;
    }
    if(scope()==='corridor') {
      const lines=route()?.lines??[], feet=width();
      if(!lines.length || !Number.isFinite(feet) || feet<50 || feet>2640)return undefined;
      return {shape:undefined,bounds:boundsOf(lines.flat(),feet/FEET_PER_METER+1),test:corridor(lines,feet/FEET_PER_METER)};
    }
    const searchRadius=radius();
    if(!Number.isFinite(searchRadius) || searchRadius<50 || searchRadius>26400) return undefined;
    const center=scope()==='station'&&station()?station()!.point:place().point;
    const meters=searchRadius/FEET_PER_METER;
    const shape=circle(center,meters);
    return {shape,bounds:boundsOf(shape.coordinates[0],1),test:(point:Point)=>distance(center,point)<=meters};
  });

  createEffect(()=>{
    const query=basisFilters(), kind=scope(), home=place(), shape=kind==='neighborhood'?neighborhood()?.geometry:iso(), selected=route(), buffer=width(), metroStop=station();
    retry();
    const settings={...defaults(),...query};
    const controller=new AbortController();
    setStudyData(undefined);setActive(undefined);setFailure('');
    if(!validDate(query.from)||!validDate(query.to)||query.from<EARLIEST||query.to>dcDate()||query.from>query.to) {
      setFailure('Choose an ordered date range between January 2008 and today.');setLoading(false);return;
    }
    if((kind==='radius'||kind==='station')&&(!Number.isFinite(query.radius)||query.radius<50||query.radius>26400)) {
      setFailure('Enter a radius from 50 feet to 5 miles.');setLoading(false);return;
    }
    let bounds, test:(p:Point)=>boolean;
    if((kind==='boundary'||kind==='neighborhood') && shape) {
      bounds=boundsOf(boundaryPoints(shape)); test=p=>withinBoundary(p,shape);
    } else if(kind==='corridor' && selected?.lines.length) {
      if(!Number.isFinite(buffer)||buffer<50||buffer>2640){setFailure('Enter a corridor distance from 50 to 2,640 feet.');setLoading(false);return;}
      bounds=boundsOf(selected.lines.flat(),buffer/FEET_PER_METER+1);test=corridor(selected.lines,buffer/FEET_PER_METER);
    } else {
      const center=kind==='station'&&metroStop?metroStop.point:home.point, meters=query.radius/FEET_PER_METER;
      bounds=boundsOf(circle(center,meters).coordinates[0],1);test=p=>distance(center,p)<=meters;
    }
    setLoading(true);
    const timeout=setTimeout(()=>{
      void study(bounds,settings,test,controller.signal).then(data=>{
        if(!controller.signal.aborted){setStudyData(data);setLoading(false);}
      }).catch(error=>{
        if(!controller.signal.aborted){setFailure((error as Error).message);setLoading(false);controller.abort();}
      });
    },100);
    onCleanup(()=>{clearTimeout(timeout);controller.abort();});
  });
  const rows=createMemo(()=>filtered(studyData()?.rows??[],filters()));
  createEffect(()=>{const incident=active();if(incident && !rows().some(row=>row.id===incident.id))setActive(undefined);});
  const methods=createMemo(()=>[...new Set((studyData()?.rows??[]).map(row=>row.method))].sort());
  const changeFilters=(patch:Partial<Filters>)=>setFilters(current=>({...current,...patch}));
  const center=()=>scope()==='neighborhood'?undefined:scope()==='station'&&station()?station()!.point:scope()==='boundary'&&destination()?destination()!.point:place().point;


  createEffect(()=>{
    const choices=routes(), f=filters(), feet=width(), enabled=compareAlternatives();
    setAlternativeCrime([]);
    if(!enabled || choices.length<2 || !validDate(f.from) || !validDate(f.to) || f.from>f.to || feet<50 || feet>2640) return;
    const controller=new AbortController();
    const groups=new Map<string,Promise<{count?:number;offenses?:Record<string,number>;error?:string}>>();
    void (async()=>{
      for(const trip of choices.slice(0,5)) {
        if(controller.signal.aborted)return;
        const shape=JSON.stringify(trip.lines);
        if(!groups.has(shape)) {
          if(!trip.lines.length) groups.set(shape,Promise.resolve({error:'Route geometry unavailable.'}));
          else {
            const meters=feet/FEET_PER_METER;
            groups.set(shape,study(boundsOf(trip.lines.flat(),meters+1),f,corridor(trip.lines,meters),controller.signal)
              .then(data=>{
                const rows=filtered(data.rows,f);
                return {count:rows.length,offenses:summarize(rows,f).offenses};
              }).catch(error=>({error:(error as Error).message})));
          }
        }
        const result=await groups.get(shape)!;
        if(!controller.signal.aborted)setAlternativeCrime(items=>[...items,result]);
      }
    })();
    onCleanup(()=>controller.abort());
  });

  function clearRoute() {
    routeController?.abort();setRoutes([]);setRouteIndex(0);setCompareAlternatives(false);setIso(undefined);setScope('radius');setRouteError('');setRouteBusy(false);
  }
  function selectPlace(value:Place) {
    clearRoute();setStation(undefined);setPinError('');setPlace(value);
  }
  function navigate(value:Tab) {
    setTab(value);
    if((value==='Explore' && scope()!=='neighborhood') || (value==='Commutes' && scope()==='neighborhood'))setScope('radius');
  }
  async function runRoute() {
    const target=destination();
    if(!target)return;
    clearRoute();
    const controller=routeController=new AbortController();
    setRouteBusy(true);
    try {
      const travelMode=mode();
      const time=travelMode==='transit'?easternToIso(travelTime()):undefined;
      const result=await getRoute({from:place().point,to:target.point,mode:travelMode,...(time?{time,arrive:arrive()}:{})},controller.signal);
      if(controller.signal.aborted)return;
      setRoutes(result);
      if(result[0]?.lines.length)setScope('corridor');
      else if(result.length)setRouteError('The trip has no complete route line for corridor analysis.');
      else setRouteError('No route was returned for these places and travel settings.');
    } catch(error){if(!controller.signal.aborted)setRouteError((error as Error).message);}
    finally{if(!controller.signal.aborted)setRouteBusy(false);}
  }
  async function runBoundary() {
    const target=destination();
    if(!target)return;
    clearRoute();
    const controller=routeController=new AbortController();
    setRouteBusy(true);
    try {
      const shape=await post<Boundary>('boundary',{center:target.point,mode:mode(),minutes:boundaryMinutes()},controller.signal);
      if(!controller.signal.aborted){setIso(shape);setScope('boundary');}
    }catch(error){if(!controller.signal.aborted)setRouteError((error as Error).message);}
    finally{if(!controller.signal.aborted)setRouteBusy(false);}
  }
  async function metroToggle() {
    if(metroVisible()){setMetroVisible(false);if(scope()==='station')setScope('radius');return;}
    if(metro().length){setMetroVisible(true);return;}
    try{setMetro(await request<Place[]>('stations'));setMetroVisible(true);}
    catch(error){setRouteError((error as Error).message);}
  }
  function selectIncident(incident:Incident,scroll:boolean) {
    setActive(incident);
    if(scroll)requestAnimationFrame(()=>document.getElementById('incident-detail')?.scrollIntoView({behavior:'smooth',block:'center'}));
  }
  function selectStation(place:Place) {
    setStation(place);setScope('station');
  }
  function buildShare() {
    const f=filters(), url=new URL(location.pathname,location.origin), p=url.searchParams;
    for(const key of ['from','to','radius','basis','category','weekday','time'] as const)if(f[key])p.set(key,String(f[key]));
    for(const offense of f.offenses)p.append('offense',offense);
    for(const method of f.methods)p.append('method',method);
    if(scope()==='neighborhood'&&neighborhood())p.set('neighborhood',neighborhoodId());
    if(shareLocation()){p.set('lon',place().point[0].toFixed(6));p.set('lat',place().point[1].toFixed(6));}
    return url.href;
  }
  async function copyShare() {
    const link=buildShare();setShareValue(link);
    try{await navigator.clipboard.writeText(link);setShareStatus('Link copied.');}
    catch{setShareStatus('Copy the link below.');}
  }
  const heading=()=>scope()==='neighborhood'?neighborhood()?.properties.name??'Neighborhood':scope()==='corridor'?'Along the route':scope()==='boundary'?'Within travel-time boundary':scope()==='station'?station()?.label??'Near Metro':'Near this address';
  const onMap=()=>tab()==='Explore'||tab()==='Commutes';
  return <>
    <header class="masthead">
      <div class="header-inner">
        <a class="brand" href="/" aria-label="DC Crime Explorer home"><span class="brand-icon" aria-hidden="true"><span/><span/><span/></span><strong>DC Crime Explorer</strong></a>
        <nav aria-label="Main navigation"><For each={['Explore','Saved places','Commutes','Compare'] as Tab[]}>{item=><button aria-current={tab()===item?'page':undefined} onClick={()=>navigate(item)}>{item}</button>}</For></nav>
      </div>
    </header>
    <main class="layout">
      <Show when={onMap()}>
        <div class="page-head">
          <div><p class="kicker"><span/>WASHINGTON, DC</p><h1>{tab()==='Commutes'?'Explore a commute':'Crime near an address'}</h1>
          <p>{tab()==='Commutes'?'See actual routes and explore reported incidents along the way.':'Explore reported incidents around a prospective home.'}</p></div>
          <button class="subtle share-button" onClick={()=>{setShowShare(!showShare());setShareStatus('');setShareValue('');}}>Share filters</button>
        </div>
        <Show when={showShare()}><section class="card share-card">
          <div class="section-head"><h2>{scope()==='neighborhood'?'Share this neighborhood view':'Share this address-radius view'}</h2><button class="icon-button" aria-label="Close sharing" onClick={()=>setShowShare(false)}>×</button></div>
          <label class="check-inline"><input type="checkbox" checked={shareLocation()} onChange={event=>{setShareLocation(event.currentTarget.checked);setShareValue('');setShareStatus('');}}/> Include the current map pin coordinates</label>
          <p class="mini">Links include filters. A neighborhood view keeps its selected neighborhood. In an address view, the recipient starts at the public example address unless you share the pin. Saved place names, notes and destinations stay in your browser.</p>
          <button class="primary" onClick={()=>void copyShare()}>Copy link</button>
          <Show when={shareValue()}><Field label="Share link"><input readOnly value={shareValue()} onFocus={event=>event.currentTarget.select()}/></Field></Show>
          <p aria-live="polite" class="mini">{shareStatus()}</p>
        </section></Show>
        <div class="map-grid">
          <aside class="sidebar card">
            <AddressInput id="main-address" value={place().label==='Shared map pin'||place().label==='Map pin'?'':place().label} onSelect={selectPlace}/>
            <Show when={tab()==='Explore'}>
              <div class="address-meta"><span class="address-chip"><i/> {place().label}</span><button class="text-button" onClick={()=>{setSavePrefill(true);navigate('Saved places');}}>Save place</button></div>
              <div class="neighborhood-controls">
                <Field label="Neighborhood"><select value={scope()==='neighborhood'?neighborhoodId():''} disabled={!neighborhoods()} onChange={event=>selectNeighborhood(event.currentTarget.value)}>
                  <option value="">Use address radius</option>
                  <optgroup label="DC Health planning neighborhoods">
                    <For each={neighborhoods()?.features.filter(item=>item.properties.group==='health')??[]}>{item=><option value={item.properties.id}>{item.properties.name}</option>}</For>
                  </optgroup>
                  <optgroup label="Business and community improvement districts">
                    <For each={neighborhoods()?.features.filter(item=>item.properties.group==='business')??[]}>{item=><option value={item.properties.id}>{item.properties.name}</option>}</For>
                  </optgroup>
                </select></Field>
                <label class="check-inline"><input type="checkbox" checked={showNeighborhoods()} disabled={!neighborhoods()} onChange={event=>setShowNeighborhoods(event.currentTarget.checked)}/> Show neighborhood outlines</label>
                <p class="mini">DC Health planning areas and business districts. Local neighborhood lines can vary.</p>
                <Show when={neighborhoodFailure()}><p class="error" role="status">{neighborhoodFailure()} <button class="text-button" onClick={()=>void loadNeighborhoods()}>Retry</button></p></Show>
              </div>
            </Show>
            <Show when={tab()==='Commutes'}>
              <section class="commute-panel">
                <h2>Route settings</h2>
                <Field label="Saved destination"><select value={destId()} onChange={event=>{setDestId(event.currentTarget.value);clearRoute();}}>
                  <option value="">Choose destination</option><For each={destinations.values()}>{item=><option value={item.id}>{item.name}</option>}</For>
                </select></Field>
                <Show when={!destinations.values().length}><button class="text-button" onClick={()=>navigate('Saved places')}>Add a saved destination</button></Show>
                <Field label="Travel mode"><select value={mode()} onChange={event=>{setMode(event.currentTarget.value as Mode);clearRoute();}}>
                  <For each={Object.entries(modeLabels).filter(([mode])=>mode!=='traffic'||health()?.traffic)}>{([value,label])=><option value={value}>{label}</option>}</For>
                </select></Field>
                <Show when={mode()==='transit'}>
                  <Field label="Schedule"><select value={arrive()?'arrive':'depart'} onChange={event=>{setArrive(event.currentTarget.value==='arrive');clearRoute();}}>
                    <option value="depart">Depart at</option><option value="arrive">Arrive by</option>
                  </select></Field>
                  <Field label="Date and time (Eastern)"><input type="datetime-local" value={travelTime()} onInput={event=>{setTravelTime(event.currentTarget.value);clearRoute();}}/></Field>
                  <p class="mini">Leave blank for a departure around now.</p>
                </Show>
                <Show when={mode()==='drive'}><p class="mini">Standard driving uses typical network speeds. <Show when={!health()?.traffic}>Live traffic is unavailable.</Show></p></Show>
                <div class="form-actions"><button class="primary" disabled={!destination()||routeBusy()} onClick={()=>void runRoute()}>Find route</button></div>
                <Show when={destination()}>{dest=><p class="mini">Straight-line distance {formatDistance(distance(place().point,dest().point))}</p>}</Show>
                <Show when={routeBusy()}><p role="status" class="mini">Loading travel analysis…</p></Show>
                <Show when={routes().length}>
                  <Field label="Route option"><select value={routeIndex()} onChange={event=>{setRouteIndex(Number(event.currentTarget.value));setScope(route()?.lines.length?'corridor':'radius');}}>
                    <For each={routes()}>{(trip,i)=><option value={i()}>{'Route '+(i()+1)+' · '+minutes(trip.seconds)+' · '+formatDistance(trip.meters)}</option>}</For>
                  </select></Field>
                  <Show when={route()}>{trip=><div class="route-summary">
                    <p><strong>{minutes(trip().seconds)}</strong> · {formatDistance(trip().meters)} · {trip().provider}</p>
                    <Show when={mode()==='transit'}><p class="mini">Transit distance may be estimated from the route line.</p></Show>
                    <Show when={mode()==='transit' && trip().departure && trip().arrival}>
                      <p class="mini">Depart {stamp(Date.parse(trip().departure!))} · Arrive {stamp(Date.parse(trip().arrival!))}</p>
                      <Show when={trip().steps?.length}><details><summary>Trip legs</summary><ol><For each={trip().steps}>{step=><li>{step}</li>}</For></ol></details></Show>
                    </Show>
                  </div>}</Show>
                  <Show when={route()?.lines.length}>
                    <Field label="Corridor distance on each side (feet)"><input type="number" min="50" max="2640" step="1" value={width()||''} onInput={event=>{setWidth(Number(event.currentTarget.value));setScope('corridor');}}/></Field>
                    <div class="form-actions"><button class="subtle" onClick={()=>setScope('corridor')} aria-pressed={scope()==='corridor'}>Study corridor</button><button class="subtle" onClick={()=>setScope('radius')} aria-pressed={scope()==='radius'}>Study address</button></div>
                  </Show>
                  <Show when={routes().length>1}>
                    <button class="subtle" aria-pressed={compareAlternatives()} onClick={()=>setCompareAlternatives(!compareAlternatives())}>Compare route options</button>
                    <Show when={compareAlternatives()}>
                      <p class="mini">Same crime filters and corridor width for each option.</p>
                      <dl class="offense-list"><For each={routes().slice(0,5)}>{(trip,i)=><div><dt>Route {i()+1} · {minutes(trip.seconds)} · {formatDistance(trip.meters)}</dt><dd>
                        {alternativeCrime()[i()]?.count!==undefined?alternativeCrime()[i()].count+' incidents':alternativeCrime()[i()]?.error?'Unavailable':'Loading…'}
                      </dd></div>}</For></dl>
                      <For each={alternativeCrime()}>{(result,i)=><Show when={result.offenses && Object.keys(result.offenses).length}><details>
                        <summary>Route {i()+1} offense counts</summary>
                        <dl class="offense-list"><For each={Object.entries(result.offenses!)}>{([name,count])=><div><dt>{titleCase(name)}</dt><dd>{count}</dd></div>}</For></dl>
                      </details></Show>}</For>
                    </Show>
                  </Show>
                </Show>
                <details><summary>Travel-time boundary</summary>
                  <p class="mini">Show areas that can reach the saved destination by the selected road mode. The boundary estimates travel time without live traffic.</p>
                  <Field label="Maximum travel time"><select value={boundaryMinutes()} onChange={event=>setBoundaryMinutes(Number(event.currentTarget.value))}>
                    <For each={[10,15,20,30,45,60]}>{n=><option value={n}>{n} min</option>}</For>
                  </select></Field>
                  <button class="subtle" disabled={!destination()||routeBusy()||['transit','traffic'].includes(mode())||!health()?.boundaries} onClick={()=>void runBoundary()}>Show travel-time area</button>
                  <Show when={!health()?.boundaries}><p class="mini">Travel-time areas are unavailable until a routing provider is connected.</p></Show>
                  <Show when={['transit','traffic'].includes(mode()) && health()?.boundaries}><p class="mini">Choose walking, cycling or driving for travel-time areas.</p></Show>
                </details>
                <button class="subtle" aria-pressed={metroVisible()} onClick={()=>void metroToggle()}>{metroVisible()?'Hide Metro stations':'Show Metro stations'}</button>
                <Show when={metroVisible()}>
                  <Field label="Study a Metro station"><select value={station()?.label??''} onChange={event=>{
                    const value=metro().find(stop=>stop.label===event.currentTarget.value);if(value)selectStation(value);else setScope('radius');
                  }}><option value="">Select station</option><For each={metro().slice().sort((a,b)=>a.label.localeCompare(b.label))}>{stop=><option>{stop.label}</option>}</For></select></Field>
                  <p class="mini">Choose a station to center the radius on that station.</p>
                </Show>
                <Show when={routeError()}><p class="error" role="alert">{routeError()}</p></Show>
              </section>
            </Show>
            <FilterPanel value={filters()} change={changeFilters} methods={methods()} hideRadius={scope()==='neighborhood'}/>
          </aside>
          <div class="map-column">
            <CrimeMap place={scope()==='neighborhood'?undefined:scope()==='station'&&station()?station():place()} destination={tab()==='Commutes'?destination():undefined}
              boundary={area()?.shape} rows={rows()} lines={tab()==='Commutes'?(route()?.lines??[]):[]} stations={tab()==='Commutes'&&metroVisible()?metro():[]}
              selected={active()} center={center()} onCloseIncident={()=>setActive(undefined)} neighborhoods={tab()==='Explore'&&showNeighborhoods()?neighborhoods():undefined} onNeighborhood={selectNeighborhood} onIncident={incident=>selectIncident(incident,false)} onStation={selectStation}
              onPin={point=>{if(safePoint(point))selectPlace({label:'Map pin',point});else setPinError('Choose a pin closer to DC.');}} />
            <Show when={pinError()}><p role="alert" class="error">{pinError()}</p></Show>
            <div class="card overview">
              <div class="section-head"><div><h2>{heading()}</h2><p class="mini">{filters().from} to {filters().to} · {filters().basis==='reported'?'Report date':'Occurrence start'}{scope()==='neighborhood'?(neighborhood()?.properties.group==='health'?' · DC Health planning area':' · Improvement district'):scope()!=='radius'?' · DC MPD coverage':''}</p></div>
                <Show when={scope()!=='radius'}><button class="subtle" onClick={()=>setScope('radius')}>Return to address</button></Show>
              </div>
              <Totals rows={rows()} filters={filters()} waiting={loading()} error={failure()}/>
              <div class="data-status" aria-live="polite">
                <Show when={loading()}><span class="spinner"/>Loading published MPD records…</Show>
                <Show when={failure()}><span class="error">{failure()}</span> <button class="text-button" onClick={()=>setRetry(i=>i+1)}>Retry</button></Show>
                <Show when={studyData()}>{data=><><span class="status-dot"/>DC GIS checked {stamp(Date.parse(data().retrievedAt))} ET{data().discarded?' · '+data().discarded+' records had unusable coordinates or IDs':''}</>}</Show>
              </div>
            </div>
            <Show when={active()}>{incident=><div id="incident-detail"><IncidentDetails incident={incident()} center={center()} close={()=>setActive(undefined)}/></div>}</Show>
          </div>
        </div>
        <Show when={studyData()}><Results rows={rows()} filters={filters()} center={center()} onIncident={incident=>selectIncident(incident,true)}/></Show>
      </Show>
      <Show when={tab()==='Saved places'}>
        <div class="page-head"><div><h1>Saved places</h1><p>Keep a shortlist of homes and the destinations you travel to.</p></div><button class="subtle" onClick={()=>navigate('Compare')}>Compare properties</button></div>
        <div class="saved-grid">
          <SavedList kind="property" items={saved.values()} current={savePrefill()?place():undefined} save={saved.save} remove={saved.remove}
            error={saved.error()} onExplore={item=>{selectPlace(item);navigate('Explore');}}/>
          <SavedList kind="destination" items={destinations.values()} save={destinations.save} remove={destinations.remove}
            error={destinations.error()} onExplore={item=>{setDestId((item as SavedPlace).id);clearRoute();navigate('Commutes');}}/>
        </div>
      </Show>
      <Show when={tab()==='Compare'}>
        <div class="page-head"><div><h1>Compare properties</h1><p>Use the same crime filters for each shortlisted home.</p></div><button class="subtle" onClick={()=>navigate('Saved places')}>Manage saved places</button></div>
        <Comparison properties={saved.values()} destinations={destinations.values()} filters={filters()}
          getRoute={getRoute} traffic={health()?.traffic??false} explore={item=>{selectPlace(item);navigate('Explore');}}/>
      </Show>
      <footer>
        <p>Crime records cover a subset of incidents reported to DC MPD. Locations are approximate street blocks. Records can be revised and historical incidents do not predict future safety.</p>
        <p><a href="https://opendata.dc.gov/search?q=crime%20incidents" target="_blank" rel="noreferrer">Open Data DC · MPD</a> · <a href="https://opendata.dc.gov/pages/addressing-in-dc" target="_blank" rel="noreferrer">DC Master Address Repository</a> · <a href="https://catalog.data.gov/dataset/dc-health-planning-neighborhoods" target="_blank" rel="noreferrer">DC Health planning neighborhoods</a> · <a href="https://catalog.data.gov/dataset/business-improvement-districts-75fcd" target="_blank" rel="noreferrer">DC business districts</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">Boundary data license</a> · <a href="https://transitous.org/sources/" target="_blank" rel="noreferrer">Transitous sources</a> · <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noreferrer">FOSSGIS</a> · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noreferrer">Fix the map</a> · <a href="https://openrouteservice.org/" target="_blank" rel="noreferrer">openrouteservice</a> · <Show when={health()?.traffic}><a href="https://www.tomtom.com/" target="_blank" rel="noreferrer">TomTom</a> · </Show><a href="https://github.com/jwgraves2/dc-crime-map" target="_blank" rel="noreferrer">Source code</a></p>
        <p>Saved places are stored in this browser. Address lookups and route requests send the required location to their respective data providers.</p>
      </footer>
    </main>
  </>;
}
render(()=> <App/>,document.getElementById('root')!);
