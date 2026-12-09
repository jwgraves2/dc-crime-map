import { createEffect, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import { request } from './api';
import { dcDate, EARLIEST, fromPreset, OFFENSES, type Filters, type Place } from './domain';

type Suggestion={label:string;key:string};
export function AddressInput(props:{id:string; value?:string; onSelect:(place:Place)=>void; label?:string}) {
  const [input,setInput]=createSignal(props.value??'');
  const [options,setOptions]=createSignal<Suggestion[]>([]);
  const [resolved,setResolved]=createSignal<Place[]>([]);
  const [searching,setSearching]=createSignal(false);
  const [busy,setBusy]=createSignal(false);
  const [status,setStatus]=createSignal('');
  const [active,setActive]=createSignal(-1);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending:AbortController|undefined;
  let selection:AbortController|undefined;
  let element!:HTMLInputElement;
  createEffect(()=>{setInput(props.value??'');setOptions([]);setResolved([]);setStatus('');});
  onCleanup(()=>{clearTimeout(timer);pending?.abort();selection?.abort();});
  function edit(value:string) {
    setInput(value); setOptions([]); setResolved([]); setActive(-1); setStatus('');
    clearTimeout(timer);pending?.abort();selection?.abort();setBusy(false);setSearching(false);
    if(value.trim().length<4) return;
    timer=setTimeout(async()=>{
      const controller=pending=new AbortController();
      setSearching(true);
      try {
        setOptions(await request<Suggestion[]>('suggest',{q:value},{signal:controller.signal}));
        if(!options().length) setStatus('No suggestions. Include the street quadrant, such as NW.');
      } catch(error) {
        if(!controller.signal.aborted) setStatus((error as Error).message);
      } finally {if(!controller.signal.aborted) setSearching(false);}
    },260);
  }
  function choose(place:Place) {
    setInput(place.label);setOptions([]);setResolved([]);setActive(-1);setStatus('');
    props.onSelect(place);
  }
  async function resolve(suggestion?:Suggestion) {
    const q=suggestion?.label??input().trim();
    if(q.length<3 || busy())return;
    clearTimeout(timer);pending?.abort();selection?.abort();
    const controller=selection=new AbortController();
    setSearching(false);setBusy(true);setOptions([]);setResolved([]);setActive(-1);setStatus('Looking up address…');
    try {
      const result=await request<Place[]>('geocode',{q,...(suggestion?{key:suggestion.key}:{})},{signal:controller.signal});
      if(controller.signal.aborted) return;
      if(result.length===1 || (suggestion && result[0])) choose(result[0]);
      else {setResolved(result);setStatus(result.length?'Choose a matching address.':'No matching DC street address.');}
    } catch(error) {
      if(!controller.signal.aborted) setStatus((error as Error).message);
    } finally {if(!controller.signal.aborted) setBusy(false);}
  }
  const count=()=>options().length||resolved().length;
  function arrow(event:KeyboardEvent) {
    if(event.key==='Escape') {
      clearTimeout(timer);pending?.abort();setSearching(false);setOptions([]);setResolved([]);setActive(-1);return;
    }
    if((event.key==='ArrowDown'||event.key==='ArrowUp') && count()) {
      event.preventDefault();
      setActive(i=>event.key==='ArrowDown'?(i+1)%count():(i<=0?count()-1:i-1));
    }
  }
  return <div class="address-field" onFocusOut={event=>{
    if(!event.currentTarget.contains(event.relatedTarget as Node|null)) {setOptions([]);setResolved([]);setActive(-1);}
  }}>
    <label for={props.id}>{props.label??'Find a DC street address'}</label>
    <form class="address-search" onSubmit={event=>{
      event.preventDefault();
      const index=active();
      if(resolved()[index]) choose(resolved()[index]);
      else void resolve(options()[index]);
    }}>
      <span class="search-symbol" aria-hidden="true">⌕</span>
      <input ref={element} id={props.id} role="combobox" aria-expanded={count()>0} aria-autocomplete="list"
        aria-controls={props.id+'-options'} aria-activedescendant={active()>=0?props.id+'-opt-'+active():undefined}
        placeholder="e.g. 1350 Pennsylvania Ave NW" autocomplete="off" spellcheck={false} maxLength={120} value={input()}
        onInput={event=>edit(event.currentTarget.value)} onKeyDown={arrow} />
      <button class="primary" type="submit" disabled={busy() || input().trim().length<3}>Find</button>
    </form>
    <Show when={count()}>
      <ul class="suggestions" role="listbox" id={props.id+'-options'} aria-label="Matching addresses">
        <For each={options()}>{(option,i)=><li role="presentation"><button role="option" type="button" id={props.id+'-opt-'+i()} aria-selected={i()===active()} onPointerDown={event=>event.preventDefault()} onClick={()=>{element.focus();void resolve(option);}}>{option.label}</button></li>}</For>
        <For each={resolved()}>{(place,i)=><li role="presentation"><button role="option" type="button" id={props.id+'-opt-'+i()} aria-selected={i()===active()} onPointerDown={event=>event.preventDefault()} onClick={()=>{element.focus();choose(place);}}>{place.label}</button></li>}</For>
      </ul>
    </Show>
    <div class="field-status" aria-live="polite">{searching()?'Finding matching addresses…':status()}</div>
  </div>;
}

const ranges=[['30d','Last 30 days'],['90d','Last 90 days'],['6m','Last 6 months'],['12m','Last year'],['24m','Last 2 years'],['60m','Last 5 years']];
const radii=[[250,'250 ft'],[500,'500 ft'],[1320,'¼ mile'],[2640,'½ mile'],[5280,'1 mile'],[10560,'2 miles']] as const;
export const titleCase=(text:string)=>text.toLowerCase().replace(/(^|[ /-])\p{L}/gu,letter=>letter.toUpperCase());
export function Field(props:{label:string;children:JSX.Element}) {
  return <label class="field"><span>{props.label}</span>{props.children}</label>;
}

export function FilterPanel(props:{value: Filters; change:(patch:Partial<Filters>)=>void; methods:string[]; hideRadius?:boolean}) {
  const [customRadius,setCustomRadius]=createSignal(false);
  const [preset,setPreset]=createSignal(props.value.to===dcDate()?(ranges.find(([id])=>fromPreset(id)===props.value.from)?.[0]??'custom'):'custom');
  function toggle(field:'offenses'|'methods',value:string,checked:boolean) {
    const old=props.value[field];
    props.change({[field]:checked?[...new Set([...old,value])]:old.filter(item=>item!==value)});
  }
  return <div class="filters">
    <div class={props.hideRadius?'':'filters-first'}>
      <Show when={!props.hideRadius}><Field label="Search radius"><select aria-label="Search radius" value={customRadius()||!radii.some(r=>r[0]===props.value.radius)?'custom':props.value.radius} onChange={event=>{
        const value=event.currentTarget.value;setCustomRadius(value==='custom');
        if(value!=='custom')props.change({radius:Number(value)});
      }}>
        <For each={radii}>{([value,label])=><option value={value}>{label}</option>}</For><option value="custom">Custom</option>
      </select></Field></Show>
      <Field label="Date range"><select aria-label="Date range" value={preset()} onChange={event=>{
        const value=event.currentTarget.value;setPreset(value);
        if(value!=='custom')props.change({from:fromPreset(value),to:dcDate()});
      }}><For each={ranges}>{([value,label])=><option value={value}>{label}</option>}</For><option value="custom">Custom</option></select></Field>
    </div>
    <Show when={!props.hideRadius&&(customRadius()||!radii.some(r=>r[0]===props.value.radius))}>
      <Field label="Custom radius in feet"><input type="number" min="50" max="26400" step="1" value={props.value.radius||''} onInput={event=>props.change({radius:Number(event.currentTarget.value)})}/></Field>
      <span class="mini">50 feet to 5 miles</span>
    </Show>
    <Show when={preset()==='custom'}><div class="filters-first">
      <Field label="From"><input type="date" min={EARLIEST} max={dcDate()} value={props.value.from} onInput={event=>props.change({from:event.currentTarget.value})}/></Field>
      <Field label="Through"><input type="date" min={EARLIEST} max={dcDate()} value={props.value.to} onInput={event=>props.change({to:event.currentTarget.value})}/></Field>
    </div></Show>
    <fieldset class="category"><legend>Crime category</legend><div class="segments category-switch">
      <For each={['','violent','property','other']}>{value=><button aria-pressed={props.value.category===value} onClick={()=>props.change({category:value})}>{value?titleCase(value):'All'}</button>}</For>
    </div></fieldset>
    <details class="more-filters">
      <summary>More filters <Show when={props.value.offenses.length+props.value.methods.length+Number(Boolean(props.value.time))+Number(Boolean(props.value.weekday))+Number(props.value.basis==='start')}>{count=><span class="count">{count()}</span>}</Show></summary>
      <Field label="Date and time measured by"><select value={props.value.basis} onChange={event=>props.change({basis:event.currentTarget.value==='start'?'start':'reported'})}>
        <option value="reported">Reported to MPD</option><option value="start">Start of occurrence</option>
      </select></Field>
      <p class="mini">Occurrence uses the recorded start. Records with no start time are omitted in that view. All times are Eastern.</p>
      <div class="filters-first">
        <Field label="Day of week"><select value={props.value.weekday} onChange={event=>props.change({weekday:event.currentTarget.value})}><option value="">Any day</option>
          <For each={['Sun','Mon','Tue','Wed','Thu','Fri','Sat']}>{day=><option>{day}</option>}</For></select></Field>
        <Field label="Time of day"><select value={props.value.time} onChange={event=>props.change({time:event.currentTarget.value})}><option value="">Any time</option>
          <option value="overnight">Midnight–6 AM</option><option value="morning">6 AM–noon</option><option value="afternoon">Noon–6 PM</option><option value="evening">6 PM–midnight</option>
        </select></Field>
      </div>
      <fieldset><legend>Offenses</legend><div class="checklist">
        <For each={[...new Set([...OFFENSES,...props.value.offenses])]}>{offense=><label><input type="checkbox" checked={props.value.offenses.includes(offense)} onChange={event=>toggle('offenses',offense,event.currentTarget.checked)}/>{titleCase(offense)}</label>}</For>
      </div></fieldset>
      <fieldset><legend>Weapon or method</legend><div class="checklist">
        <For each={[...new Set(['GUN','KNIFE','OTHERS','Unknown',...props.methods,...props.value.methods])]}>{method=><label><input type="checkbox" checked={props.value.methods.includes(method)} onChange={event=>toggle('methods',method,event.currentTarget.checked)}/>{titleCase(method)}</label>}</For>
      </div></fieldset>
    </details>
  </div>;
}
