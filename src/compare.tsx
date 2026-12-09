import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { filtered, study } from './api';
import { Field, titleCase } from './controls';
import { boundsOf, circle, corridor, csvField, distance, FEET_PER_METER, modeLabels, OFFENSES, summarize,
  type Filters, type Incident, type Mode, type Point, type SavedPlace, type Trip } from './domain';
import { download, formatDistance, minutes, Trend } from './results';

type Housing = {id:string;rows?:Incident[];error?:string};
type Metric = {trip?:Trip; count?:number; error?:string; corridorError?:string};
const cash=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2});
const wait=()=>new Promise<void>(resolve=>setTimeout(resolve,1150));

export function Comparison(props:{
  properties:SavedPlace[]; destinations:SavedPlace[]; filters:Filters; traffic:boolean;
  getRoute:(query:{from:Point;to:Point;mode:Mode},signal?:AbortSignal)=>Promise<Trip[]>;
  explore:(place:SavedPlace)=>void;
}) {
  const modes=():Mode[]=>props.traffic?['walk','bike','drive','traffic','transit']:['walk','bike','drive','transit'];
  const [crime,setCrime]=createSignal<Housing[]>([]);
  const [housingBusy,setHousingBusy]=createSignal(false);
  const [destId,setDestId]=createSignal('');
  const [mode,setMode]=createSignal<Mode>('walk');
  const [travel,setTravel]=createSignal<Record<string,Metric>>({});
  const [travelBusy,setTravelBusy]=createSignal(false);
  const [width,setWidth]=createSignal(500);
  const [cap,setCap]=createSignal(0);
  const [sort,setSort]=createSignal('rent');
  const [descending,setDescending]=createSignal(false);
  const [selection,setSelection]=createSignal<string[]>([]);
  const [shareDest,setShareDest]=createSignal(false);
  const [offenses,setOffenses]=createSignal(false);
  const destination=()=>props.destinations.find(d=>d.id===destId());
  let travelController:AbortController|undefined;
  onCleanup(()=>travelController?.abort());
  const key=(id:string,transport:Mode)=>[id,destId(),transport,width()].join('|');
  const values=createMemo(()=>new Map(crime().map(c=>[c.id,c])));
  const details=(id:string)=>values().get(id);
  const overview=createMemo(()=>new Map(props.properties.map(p=>[p.id,summarize(details(p.id)?.rows??[],props.filters)])));
  const metric=(id:string,transport=mode())=>travel()[key(id,transport)];
  const measurement=(property:SavedPlace,key:string):number|undefined=>{
    if(key==='rent')return property.rent;
    if(key==='distance')return destination()?distance(property.point,destination()!.point):undefined;
    if(key==='routeDistance')return metric(property.id)?.trip?.meters??undefined;
    if(key==='corridor')return metric(property.id)?.count;
    if(key==='commute')return metric(property.id)?.trip?.seconds;
    if(modes().includes(key as Mode))return metric(property.id,key as Mode)?.trip?.seconds;
    if(key==='total') return details(property.id)?.rows?.length;
    if(!details(property.id)?.rows)return undefined;
    if(key==='violent'||key==='property'||key==='other')return overview().get(property.id)?.categories[key];
    return overview().get(property.id)?.offenses[key]??0;
  };
  const shown=createMemo(()=>props.properties.filter(p=>{
    if(!cap())return true;
    const value=metric(p.id)?.trip?.seconds;
    return value!==undefined && value<=cap()*60;
  }).slice().sort((a,b)=>{
    const first=measurement(a,sort()), second=measurement(b,sort());
    if(first===undefined) return second===undefined?a.name.localeCompare(b.name):1;
    if(second===undefined) return -1;
    return (first-second)*(descending()?-1:1)||a.name.localeCompare(b.name);
  }));
  createEffect(()=>{
    const properties=props.properties, filters={...props.filters};
    const controller=new AbortController();
    setCrime([]);setHousingBusy(Boolean(properties.length));
    void (async()=>{
      for(const p of properties) {
        const meters=filters.radius/FEET_PER_METER;
        let result:Housing;
        try {
          const data=await study(boundsOf(circle(p.point,meters).coordinates[0],1),filters,point=>distance(point,p.point)<=meters,controller.signal);
          result={id:p.id,rows:filtered(data.rows,filters)};
        } catch(error) {result={id:p.id,error:(error as Error).message};}
        if(controller.signal.aborted)return;
        setCrime(c=>[...c,result]);
      }
      setHousingBusy(false);
    })();
    onCleanup(()=>controller.abort());
  });
  function resetTravel() {
    travelController?.abort();setTravelBusy(false);
  }
  function record(id:string, value:Metric) {setTravel(current=>({...current,[id]:value}));}
  async function loadTravels() {
    const target=destination();
    if(!target || travelBusy())return;
    const transport=mode(), buffer=width(), filters={...props.filters}, properties=props.properties.slice();
    const controller=travelController=new AbortController();
    setTravelBusy(true);
    try {
      for(const [index,property] of properties.entries()) {
        if(index)await wait();
        if(controller.signal.aborted) return;
        const id=key(property.id,transport);
        let trip:Trip|undefined;
        try {
          trip=(await props.getRoute({from:property.point,to:target.point,mode:transport},controller.signal))[0];
          if(!trip)throw new Error('No route available.');
        } catch(error) {if(!controller.signal.aborted)record(id,{error:(error as Error).message});continue;}
        if(!trip.lines.length) {
          if(!controller.signal.aborted)record(id,trip.meters===0?{trip,count:0}:{trip,corridorError:'Route geometry unavailable.'});
          continue;
        }
        const pad=buffer/FEET_PER_METER;
        try {
          const data=await study(boundsOf(trip.lines.flat(),pad+1),filters,corridor(trip.lines,pad),controller.signal);
          if(!controller.signal.aborted)record(id,{trip,count:filtered(data.rows,filters).length});
        } catch(error) {if(!controller.signal.aborted)record(id,{trip,corridorError:(error as Error).message});}
      }
    } finally {if(!controller.signal.aborted)setTravelBusy(false);}
  }
  function exportResults() {
    const target=destination();
    const exportDestination=shareDest()&&Boolean(target);
    const selected=shown().filter(p=>selection().includes(p.id));
    const columns=['Property','Address','Monthly rent','Filter from','Filter through','Date basis','Radius (ft)','Category filter','Offense filters','Method filters','Weekday filter','Time filter','Violent incidents','Property incidents','Other incidents','Offense counts (JSON)','Monthly trend (JSON)','Crime status',...(exportDestination?['Destination name','Destination address','Straight-line distance (m)',...modes().map(m=>modeLabels[m]+' (min)'),'Corridor travel mode','Corridor distance per side (ft)','Corridor incidents','Route distance (m)','Routing status']:[])];
    const f=props.filters;
    const rows=selected.map(p=>{
      const item=details(p.id), counts=overview().get(p.id), selectedMetric=metric(p.id);
      return [p.name,p.label,p.rent,f.from,f.to,f.basis,f.radius,f.category,f.offenses.join(', '),f.methods.join(', '),f.weekday,f.time,
        item?.rows?counts?.categories.violent:undefined,item?.rows?counts?.categories.property:undefined,item?.rows?counts?.categories.other:undefined,
        item?.rows?JSON.stringify(counts?.offenses):undefined,item?.rows?JSON.stringify(counts?.months):undefined,item?.error??(item?.rows?'Complete':'Pending'),
        ...(exportDestination?[target?.name,target?.label,Math.round(distance(p.point,target!.point)),...modes().map(m=>{
          const seconds=metric(p.id,m)?.trip?.seconds;return seconds===undefined?undefined:Math.round(seconds/60);
        }),modeLabels[mode()],width(),selectedMetric?.count,selectedMetric?.trip?.meters,selectedMetric?.error??selectedMetric?.corridorError??'']:[])];
    });
    download('dc-crime-property-comparison.csv',[columns,...rows].map(row=>row.map(csvField).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  }
  function value(property:SavedPlace, key:string) {
    const n=measurement(property,key);
    if(n===undefined)return '—';
    if(key==='rent')return cash.format(n);
    if(key==='distance'||key==='routeDistance')return formatDistance(n);
    if(key==='commute'||modes().includes(key as Mode))return minutes(n);
    return n.toLocaleString();
  }
  return <Show when={props.properties.length} fallback={<section class="card"><h2>Your shortlist is empty</h2><p>Add properties from Saved places to compare their reported crime and commutes.</p></section>}>
    <section class="card comparison-controls">
      <div class="section-head"><div><h2>Comparison settings</h2><p class="mini">{props.filters.from} to {props.filters.to} · {props.filters.radius.toLocaleString()} ft radius · {props.filters.basis==='reported'?'Report date':'Occurrence start'}. Update filters in Explore.</p></div></div>
      <div class="comparison-fields">
        <Field label="Destination"><select value={destId()} onChange={event=>{resetTravel();setDestId(event.currentTarget.value);}}>
          <option value="">Choose destination</option><For each={props.destinations}>{d=><option value={d.id}>{d.name}</option>}</For>
        </select></Field>
        <Field label="Commute and corridor mode"><select value={mode()} onChange={event=>{resetTravel();setMode(event.currentTarget.value as Mode);}}>
          <For each={modes()}>{m=><option value={m}>{modeLabels[m]}</option>}</For>
        </select></Field>
        <Field label="Maximum commute"><select value={cap()} onChange={event=>setCap(Number(event.currentTarget.value))}>
          <option value="0">Any time</option><For each={[10,15,20,30,45,60]}>{n=><option value={n}>{n} min</option>}</For>
        </select></Field>
        <Field label="Corridor distance (ft)"><input type="number" min="50" max="2640" value={width()||''} onInput={event=>{resetTravel();setWidth(Number(event.currentTarget.value));}}/></Field>
        <Field label="Sort properties by"><select value={sort()} onChange={event=>setSort(event.currentTarget.value)}>
          <For each={[['rent','Monthly rent'],['total','All incidents'],['violent','Violent incidents'],['property','Property incidents'],['other','Other incidents'],['distance','Straight-line distance'],['routeDistance','Route distance'],['commute','Selected-mode commute'],['corridor','Commute corridor incidents'],...modes().map(m=>[m,modeLabels[m]]),...OFFENSES.map(o=>[o,titleCase(o)])]}>{([key,label])=><option value={key}>{label}</option>}</For>
        </select></Field>
        <Field label="Sort direction"><select value={descending()?'high':'low'} onChange={event=>setDescending(event.currentTarget.value==='high')}><option value="low">Lowest first</option><option value="high">Highest first</option></select></Field>
      </div>
      <div class="form-actions">
        <button class="primary" disabled={!destination()||travelBusy()||width()<50||width()>2640} onClick={()=>void loadTravels()}>Load {modeLabels[mode()].toLowerCase()} commutes</button>
        <label class="check-inline"><input type="checkbox" checked={offenses()} onChange={event=>setOffenses(event.currentTarget.checked)}/> Show all offense counts</label>
      </div>
      <Show when={cap()}><p class="mini">The time limit uses {modeLabels[mode()].toLowerCase()}. Properties without an estimate are hidden.</p></Show>
      <Show when={housingBusy()||travelBusy()}><p class="mini" role="status">{housingBusy()?'Loading comparable incident counts…':'Loading routes and corridor counts…'}</p></Show>
    </section>
    <Show when={shown().length} fallback={<section class="card"><p>No properties have a loaded estimate within this commute limit.</p></section>}>
      <div class="comparison-grid"><For each={shown()}>{p=><article class="card comparison-property">
        <div class="section-head"><div><h2>{p.name}</h2><p class="mini">{p.label}</p></div><button class="text-button" onClick={()=>props.explore(p)}>Explore</button></div>
        <dl class="offense-list"><For each={[['rent','Monthly rent'],['total','All incidents'],['violent','Violent incidents'],['property','Property incidents'],['other','Other incidents']]}>{([key,label])=><div><dt>{label}</dt><dd>{value(p,key)}</dd></div>}</For></dl>
        <Show when={details(p.id)?.error}><p class="error" role="status">{details(p.id)?.error}</p></Show>
        <Show when={details(p.id)?.rows}><h3>Monthly trend</h3><Trend months={overview().get(p.id)!.months} compact/></Show>
        <Show when={offenses() && details(p.id)?.rows}><dl class="offense-list">
          <For each={[...new Set([...OFFENSES,...Object.keys(overview().get(p.id)?.offenses??{})])]}>{offense=><div><dt>{titleCase(offense)}</dt><dd>{value(p,offense)}</dd></div>}</For>
        </dl></Show>
        <Show when={destination()}>
          <h3>Commute to {destination()?.name}</h3>
          <dl class="offense-list"><For each={[['distance','Straight-line distance'],...modes().map(m=>[m,modeLabels[m]]),['routeDistance','Selected-mode route distance'],['corridor','Selected-mode corridor incidents']]}>
            {([key,label])=><div><dt>{label}</dt><dd>{value(p,key)}</dd></div>}
          </For></dl>
          <Show when={metric(p.id)?.error||metric(p.id)?.corridorError}><p class="error" role="status">{metric(p.id)?.error??metric(p.id)?.corridorError}</p></Show>
        </Show>
        <label class="check-inline"><input type="checkbox" checked={selection().includes(p.id)} onChange={event=>setSelection(s=>event.currentTarget.checked?[...s,p.id]:s.filter(id=>id!==p.id))}/> Include in comparison export</label>
      </article>}</For></div>
    </Show>
    <div class="card comparison-export">
      <h2>Export comparison</h2>
      <p class="mini">Exports contain selected property addresses, rents, and computed statistics.</p>
      <div class="form-actions">
        <button class="subtle" disabled={!shown().some(p=>selection().includes(p.id))} onClick={exportResults}>Export selected properties as CSV</button>
        <Show when={destination()}><label class="check-inline"><input type="checkbox" checked={shareDest()} onChange={event=>setShareDest(event.currentTarget.checked)}/> Include destination and commute details</label></Show>
      </div>
    </div>
  </Show>;
}
