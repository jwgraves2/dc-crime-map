import { createMemo, createSignal, For, Show } from 'solid-js';
import { categoryOf, csvField, distance, FEET_PER_METER, stamp, summarize, type Filters, type Incident, type Point } from './domain';
import { titleCase } from './controls';

export const formatDistance = (meters:number|null) => meters===null?'Unknown distance':meters*FEET_PER_METER<1000?Math.round(meters*FEET_PER_METER).toLocaleString()+' ft':(meters/1609.344).toFixed(2)+' mi';
export const minutes = (seconds:number) => Math.round(seconds/60)+' min';
export function download(name:string, content:string, type:string) {
  const url=URL.createObjectURL(new Blob([content],{type}));
  const anchor=document.createElement('a');
  anchor.href=url;anchor.download=name;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const numberFormat=new Intl.NumberFormat('en-US');
type Summary=ReturnType<typeof summarize>;
export function Totals(props:{rows:Incident[]; filters:Filters; waiting:boolean; error:string}) {
  const summary=createMemo(()=>summarize(props.rows,props.filters));
  return <div class="totals" aria-label="Incident totals">
    <For each={[
      ['Total incidents',()=>props.rows.length,'total'],
      ['Violent',()=>summary().categories.violent,'violent'],
      ['Property',()=>summary().categories.property,'property'],
    ] as const}>{([label,get,kind])=><div class={'metric '+kind}>
      <span>{label}</span><strong>{props.waiting||props.error?'—':numberFormat.format(get())}</strong>
    </div>}</For>
    <Show when={summary().categories.other>0}><div class="metric other"><span>Other</span><strong>{summary().categories.other}</strong></div></Show>
  </div>;
}
export function Trend(props:{months:Summary['months']; compact?:boolean}) {
  const values=()=>Object.entries(props.months);
  const max=()=>Math.max(1,...values().map(([,count])=>count));
  const short=(month:string)=>new Intl.DateTimeFormat('en-US',{month:'short',year:'2-digit',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));
  return <div classList={{'trend':true,'compact-trend':Boolean(props.compact)}}>
    <div class="trend-bars" role="img" aria-label={values().map(([month,count])=>short(month)+' '+count).join(', ')||'No months'}>
      <For each={values()}>{([month,value])=><span title={short(month)+': '+value} style={{height:Math.max(2,value/max()*100)+'%'}}/>}</For>
    </div>
    <div class="trend-labels"><span>{values()[0]&&short(values()[0][0])}</span><span>{values().at(-1)&&short(values().at(-1)![0])}</span></div>
  </div>;
}
export function IncidentDetails(props:{incident:Incident; center?:Point; close?:()=>void; onMap?:boolean}) {
  return <aside class="details-card" aria-label={props.onMap?'Incident on map':'Selected incident'}>
    <div class="section-head"><h3>{titleCase(props.incident.offense)}</h3><Show when={props.close}><button aria-label="Close incident details" class="icon-button" onClick={()=>props.close?.()}>×</button></Show></div>
    <p>{titleCase(props.incident.block)}<Show when={props.center}>{center=><> · {formatDistance(distance(center(),props.incident.point))} from the selected location</>}</Show></p>
    <dl>
      <div><dt>Method</dt><dd>{titleCase(props.incident.method)}</dd></div>
      <div><dt>Reported to MPD</dt><dd>{stamp(props.incident.reported)}</dd></div>
      <div><dt>Occurrence start</dt><dd>{stamp(props.incident.start)}</dd></div>
      <div><dt>Occurrence end</dt><dd>{stamp(props.incident.end)}</dd></div>
    </dl>
  </aside>;
}
export function Results(props:{rows:Incident[]; center?:Point; filters:Filters; onIncident:(incident:Incident)=>void}) {
  const [sort,setSort]=createSignal<'date'|'offense'|'method'|'block'|'distance'>('date');
  const [reverse,setReverse]=createSignal(true);
  const [limit,setLimit]=createSignal(30);
  const summary=createMemo(()=>summarize(props.rows,props.filters));
  const ordered=createMemo(()=>{
    const sortBy=sort(), direction=reverse()?-1:1, basis=props.filters.basis;
    const center=props.center;
    return props.rows.map(row=>({row,meters:center?distance(center,row.point):0})).sort((a,b)=>{
      let compare=0;
      if(sortBy==='date') compare=(a.row[basis]??0)-(b.row[basis]??0);
      else if(sortBy==='distance') compare=a.meters-b.meters;
      else compare=a.row[sortBy].localeCompare(b.row[sortBy]);
      return compare*direction || a.row.id.localeCompare(b.row.id);
    });
  });
  function exportCsv() {
    const headings=['Offense','Crime category','Method','Approximate block','Reported (Eastern)','Occurrence start (Eastern)','Occurrence end (Eastern)',...(props.center?['Distance from selected location (ft)']:[])];
    const rows=ordered().map(({row,meters})=>[row.offense,categoryOf(row.offense),row.method,row.block,stamp(row.reported),stamp(row.start),stamp(row.end),...(props.center?[Math.round(meters*FEET_PER_METER)]:[])]);
    download('dc-crime-incidents.csv',[headings,...rows].map(record=>record.map(csvField).join(',')).join('\r\n'),'text/csv;charset=utf-8');
  }
  function sortHeader(key:ReturnType<typeof sort>,label:string) {
    return <th scope="col" aria-sort={sort()===key?(reverse()?'descending':'ascending'):'none'}><button onClick={()=>{
      if(sort()===key)setReverse(!reverse());else{setSort(key);setReverse(key==='date');}
    }}>{label}<Show when={sort()===key}><span aria-hidden="true"> {reverse()?'↓':'↑'}</span></Show></button></th>;
  }
  return <>
    <div class="insights">
      <section class="card"><h2>Monthly trend</h2><p class="mini">By {props.filters.basis==='reported'?'report date':'occurrence start'}. First and last months may be partial.</p><Trend months={summary().months}/></section>
      <section class="card"><h2>Offense counts</h2>
        <Show when={Object.keys(summary().offenses).length} fallback={<p class="muted">No incidents match these filters.</p>}>
          <dl class="offense-list"><For each={Object.entries(summary().offenses).sort((a,b)=>b[1]-a[1])}>{([name,count])=><div><dt>{titleCase(name)}</dt><dd>{numberFormat.format(count)}</dd></div>}</For></dl>
        </Show>
      </section>
    </div>
    <section class="card incidents">
      <div class="section-head"><div><h2>Incidents</h2><p class="mini">{numberFormat.format(props.rows.length)} matching records · Eastern time</p></div>
        <button class="subtle" disabled={!props.rows.length} onClick={exportCsv}>Export CSV</button></div>
      <Show when={props.rows.length} fallback={<p class="muted">No matching incidents were found in the published data for this area and time range.</p>}>
        <div class="table-wrap" tabindex="0" aria-label="Incident table, horizontally scrollable">
          <table><thead><tr>
            {sortHeader('offense','Offense')}{sortHeader('date',props.filters.basis==='reported'?'Reported':'Occurrence start')}
            {sortHeader('method','Method')}{sortHeader('block','Approximate block')}<Show when={props.center}>{sortHeader('distance','Distance')}</Show>
          </tr></thead><tbody>
            <For each={ordered().slice(0,limit())}>{({row,meters})=><tr>
              <td><button class="text-button" onClick={()=>props.onIncident(row)}>{titleCase(row.offense)}</button></td><td>{stamp(row[props.filters.basis])}</td>
              <td>{titleCase(row.method)}</td><td>{titleCase(row.block)}</td><Show when={props.center}><td>{formatDistance(meters)}</td></Show>
            </tr>}</For>
          </tbody></table>
        </div>
        <Show when={ordered().length>limit()}><button class="subtle more-rows" onClick={()=>setLimit(limit()+50)}>Show more incidents</button></Show>
      </Show>
    </section>
  </>;
}
