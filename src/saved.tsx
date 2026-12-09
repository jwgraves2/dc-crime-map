import { createSignal, For, Show } from 'solid-js';
import { AddressInput, Field } from './controls';
import type { Place, SavedPlace } from './domain';
import { download } from './results';

const safeURL=(input:string)=>{
  try {const url=new URL(input);return ['https:','http:'].includes(url.protocol)?url.href:undefined;}
  catch{return undefined;}
};
export function useSaved(key:string) {
  const [values,setValues]=createSignal<SavedPlace[]>([]);
  const [error,setError]=createSignal('');
  try {
    const raw=localStorage.getItem('dc-crime-explorer.v1.'+key);
    if(raw) {
      const parsed:unknown=JSON.parse(raw);
      if(Array.isArray(parsed)) setValues(parsed.filter(p=>p && typeof p.id==='string' && typeof p.label==='string' && typeof p.name==='string'
        && Array.isArray(p.point) && p.point.length===2 && p.point.every(Number.isFinite)));
    }
  } catch {setError('The browser could not read saved places.');}
  function change(items:SavedPlace[]) {
    try {
      localStorage.setItem('dc-crime-explorer.v1.'+key,JSON.stringify(items));
      setValues(items);setError('');
      return true;
    } catch {setError('The browser could not save this change. Check local storage settings.');return false;}
  }
  function save(value:SavedPlace) {
    const old=values();
    return change(old.some(item=>item.id===value.id)?old.map(item=>item.id===value.id?value:item):[...old,value]);
  }
  return { values,error,save,remove:(id:string)=>change(values().filter(item=>item.id!==id)) };
}
export function SavedList(props:{
  kind:'property'|'destination'; items:SavedPlace[]; current?:Place; openId?:string;
  save:(place:SavedPlace)=>boolean; remove:(id:string)=>boolean; onExplore:(place:Place)=>void; error:string;
}) {
  const [editing,setEditing]=createSignal<SavedPlace>();
  const [chosen,setChosen]=createSignal<Place>();
  const [error,setError]=createSignal('');
  const [chosenIds,setChosenIds]=createSignal<string[]>([]);
  const [includeNotes,setIncludeNotes]=createSignal(false);
  const kind=()=>props.kind;
  function edit(item?:SavedPlace, prefill?:Place) {
    const place=prefill??item;
    setChosen(place);setError('');setEditing(item??{id:crypto.randomUUID(),label:'',point:[0,0],name:''});
  }
  function submit(event:SubmitEvent) {
    event.preventDefault();
    const form=event.currentTarget as HTMLFormElement, formData=new FormData(form);
    const base=editing(), place=chosen();
    if(!base || !place) {setError('Select an address from the DC lookup.');return;}
    const name=String(formData.get('name')??'').trim();
    if(!name) {setError('Enter a name.');return;}
    const rent=Number(formData.get('rent')), rawListing=String(formData.get('listing')??'').trim();
    const listing=rawListing?safeURL(rawListing):undefined;
    if(rawListing && !listing) {setError('Enter a listing link that begins with https:// or http://.');return;}
    if(props.save({...base,...place,name,rent:formData.get('rent') && Number.isFinite(rent)?rent:undefined,listing,
      notes:String(formData.get('notes')??'').trim()||undefined}))setEditing(undefined);
  }
  function exportSelected() {
    const items=props.items.filter(item=>chosenIds().includes(item.id)).map(({id,notes,...item})=>({...item,...(includeNotes()?{notes}:{})}));
    download('dc-crime-'+kind()+'-selection.json',JSON.stringify({[kind()==='property'?'properties':'destinations']:items},null,2),'application/json');
  }
  return <section class="card saved-list">
    <div class="section-head"><div><h2>{kind()==='property'?'Saved properties':'Saved destinations'}</h2>
      <p class="mini">{kind()==='property'?'Shortlist prospective homes.':'Save work, school, the gym, or any frequent stop.'}</p></div>
      <button class="primary" onClick={()=>edit()}>Add {kind()}</button></div>
    <Show when={props.current && kind()==='property' && !editing()}><button class="subtle" onClick={()=>edit(undefined,props.current)}>Use current address</button></Show>
    <Show when={editing()} keyed>{item=><div class="editor">
      <h3>{item.label?'Edit':'Add'} {kind()}</h3>
      <AddressInput id={'edit-'+kind()} value={chosen()?.label} onSelect={setChosen} label={'Find a '+kind()+' address'}/>
      <form onSubmit={submit}>
        <Field label="Custom name"><input required name="name" maxLength={80} placeholder={kind()==='property'?'e.g. Capitol Hill apartment':'e.g. Work'} value={item.name}/></Field>
        <Show when={kind()==='property'}>
          <div class="filters-first"><Field label="Monthly rent ($)"><input name="rent" type="number" min="0" max="1000000" step="0.01" value={item.rent??''}/></Field>
          <Field label="Listing URL"><input type="url" name="listing" value={item.listing??''} maxlength={500}/></Field></div>
          <Field label="Personal notes"><textarea name="notes" rows={3} maxlength={1500}>{item.notes??''}</textarea></Field>
        </Show>
        <div class="form-actions"><button type="submit" class="primary">Save {kind()}</button><button type="button" class="subtle" onClick={()=>setEditing(undefined)}>Cancel</button></div>
        <Show when={error()}><p class="error" role="alert">{error()}</p></Show>
      </form>
    </div>}</Show>
    <Show when={props.error}><p class="error" role="alert">{props.error}</p></Show>
    <Show when={props.items.length} fallback={<p class="empty">Your saved {kind()==='property'?'properties':'destinations'} will appear here.</p>}>
      <div class="saved-items"><For each={props.items}>{item=><article class="saved-item">
        <div><h3>{item.name}</h3><p>{item.label}</p>
          <Show when={item.rent!==undefined}><p>{new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(item.rent!)} / month</p></Show>
          <Show when={item.listing && safeURL(item.listing)}>{link=><a href={link()} target="_blank" rel="noopener noreferrer">Listing</a>}</Show>
          <Show when={item.notes}><p class="saved-notes">{item.notes}</p></Show>
        </div>
        <div class="item-actions">
          <button class="text-button" onClick={()=>props.onExplore(item)}>{kind()==='property'?'Explore':'Set destination'}</button>
          <button class="text-button" onClick={()=>edit(item)}>Edit</button>
          <button class="text-button danger" onClick={()=>{if(window.confirm('Remove '+item.name+' from this browser?'))props.remove(item.id);}}>Remove</button>
        </div>
        <label class="check-inline"><input type="checkbox" checked={chosenIds().includes(item.id)} onChange={event=>setChosenIds(current=>event.currentTarget.checked?[...current,item.id]:current.filter(id=>id!==item.id))}/> Include in export</label>
      </article>}</For></div>
      <div class="form-actions"><button class="subtle" onClick={exportSelected} disabled={!props.items.some(item=>chosenIds().includes(item.id))}>Export selected {kind()==='property'?'properties':'destinations'}</button>
      <Show when={kind()==='property'}><label class="check-inline"><input type="checkbox" checked={includeNotes()} onChange={event=>setIncludeNotes(event.currentTarget.checked)}/> Include notes</label></Show></div>
      <p class="mini">Exports include the addresses and coordinates of selected places.</p>
    </Show>
  </section>;
}
