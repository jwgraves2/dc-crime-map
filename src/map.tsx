import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from 'solid-js';
import maplibre, { type GeoJSONSource, type Map as GLMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { categoryOf, type Boundary, type Incident, type Neighborhoods, type Place, type Point } from './domain';
import { IncidentDetails } from './results';
import 'maplibre-gl/dist/maplibre-gl.css';

type Display = 'clusters' | 'points' | 'heat';
const collection = (features: Feature[] = []): FeatureCollection => ({type:'FeatureCollection',features});
const feature = (geometry:Geometry, properties:Record<string,unknown> = {}): Feature => ({type:'Feature',geometry,properties});
const style='https://tiles.openfreemap.org/styles/positron';

export function CrimeMap(props:{
  place:Place | undefined; destination?:Place; boundary?:Boundary; rows:Incident[];
  lines:Point[][]; stations:Place[]; selected:Incident | undefined;
  neighborhoods?:Neighborhoods; onNeighborhood:(id:string)=>void;
  center?:Point; onCloseIncident:()=>void;
  onIncident:(incident:Incident)=>void; onStation:(station:Place)=>void; onPin:(point:Point)=>void;
}) {
  let element!: HTMLDivElement, map: GLMap | undefined;
  const [ready,setReady]=createSignal(false);
  const [mapError,setMapError]=createSignal('');
  const [display,setDisplay]=createSignal<Display>('clusters');
  const [pinMode,setPinMode]=createSignal(false);
  const [hovered,setHovered]=createSignal<Incident>();
  const byId=createMemo(()=>new Map(props.rows.map(row=>[row.id,row])));
  const preview=()=>pinMode()?undefined:props.selected??hovered();
  const pinned=()=>Boolean(props.selected && preview()?.id===props.selected.id);
  let mapMarker:maplibre.Marker|undefined;
  let destMarker:maplibre.Marker|undefined;
  let selectedMarker:maplibre.Marker|undefined;
  onMount(()=>{
    try {
      const instance=map=new maplibre.Map({container:element,style,center:[-77.035,38.905],zoom:12.3,
        minZoom:7,maxZoom:20,maxBounds:[[-79.5,36.9],[-74.7,40.8]],attributionControl:{compact:true},
        renderWorldCopies:false});
      instance.addControl(new maplibre.NavigationControl({showCompass:false}),'top-right');
      instance.dragRotate.disable();
      instance.touchZoomRotate.disableRotation();
      const resize=new ResizeObserver(()=>instance.resize());
      resize.observe(element);
      instance.on('error',()=>{if(!ready()) setMapError('The street basemap could not load. Incident details remain available below.');});
      instance.once('style.load',()=>{
        setMapError('');
        for(const id of ['area','point','cluster','route','station','neighborhood']) {
          instance.addSource(id,{type:'geojson',data:collection(),...(id==='cluster'?{cluster:true,clusterRadius:38,clusterMaxZoom:15}:{})});
        }
        instance.addLayer({id:'neighborhood-fill',type:'fill',source:'neighborhood',paint:{'fill-color':'#535191','fill-opacity':0.04}});
        instance.addLayer({id:'neighborhood-outline',type:'line',source:'neighborhood',paint:{
          'line-color':['match',['get','group'],'business','#a85425','#56518c'],'line-width':['interpolate',['linear'],['zoom'],10,1,15,2.2],'line-opacity':0.8,
        }});
        instance.addLayer({id:'neighborhood-names',type:'symbol',source:'neighborhood',minzoom:11,layout:{
          'text-field':['get','name'],'text-size':['interpolate',['linear'],['zoom'],11,10,15,14],'text-max-width':12,
        },paint:{'text-color':['match',['get','group'],'business','#8f421b','#333161'],'text-halo-color':'#fff','text-halo-width':1.5}});
        instance.addLayer({id:'shade',type:'fill',source:'area',paint:{'fill-color':'#0c7c7b','fill-opacity':0.12}});
        instance.addLayer({id:'ring',type:'line',source:'area',paint:{'line-color':'#086c73','line-width':2,'line-dasharray':[3,2]}});
        instance.addLayer({id:'heat',type:'heatmap',source:'point',layout:{visibility:'none'},paint:{
          'heatmap-radius':['interpolate',['linear'],['zoom'],11,15,18,39],'heatmap-intensity':1.2,'heatmap-opacity':0.82,
          'heatmap-color':['interpolate',['linear'],['heatmap-density'],0,'rgba(25,110,119,0)',0.23,'#3e9da4',0.42,'#72c4a1',0.63,'#f5d168',0.83,'#e27f56',1,'#ad3458'],
        }});
        instance.addLayer({id:'route-edge',type:'line',source:'route',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'white','line-width':8}});
        instance.addLayer({id:'route-line',type:'line',source:'route',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#3c51b5','line-width':5}});
        for(const [id,source] of [['raw','point'],['single','cluster']]) {
          instance.addLayer({id,type:'circle',source,filter:['!', ['has','point_count']],paint:{
            'circle-radius':['interpolate',['linear'],['zoom'],10,3,17,7],'circle-color':['match',['get','category'],'violent','#b54158','property','#147781','#6c7283'],
            'circle-stroke-color':'white','circle-stroke-width':1.3,
          }});
        }
        instance.addLayer({id:'clusters',type:'circle',source:'cluster',filter:['has','point_count'],paint:{
          'circle-radius':['step',['get','point_count'],15,20,19,100,24,500,29],
          'circle-color':['step',['get','point_count'],'#255e6c',50,'#254a61',200,'#283757'],
          'circle-stroke-width':2,'circle-stroke-color':'white',
        }});
        instance.addLayer({id:'cluster-label',type:'symbol',source:'cluster',filter:['has','point_count'],layout:{
          'text-field':['get','point_count_abbreviated'],'text-size':12,
        },paint:{'text-color':'white'}});
        instance.addLayer({id:'stations',type:'circle',source:'station',paint:{
          'circle-radius':7,'circle-color':'#312651','circle-stroke-color':'white','circle-stroke-width':2,
        }});
        instance.addLayer({id:'station-label',type:'symbol',source:'station',layout:{'text-field':'M','text-size':8,
          'text-allow-overlap':true},paint:{'text-color':'white'}});
        const pointLayers=['raw','single','clusters','stations'];
        const nearby=(point:maplibre.Point, layers:string[], padding:number)=>{
          return instance.queryRenderedFeatures(point,{layers})[0] ??
            instance.queryRenderedFeatures([
              [point.x-padding,point.y-padding],[point.x+padding,point.y+padding],
            ],{layers})[0];
        };
        instance.on('mousemove',event=>{
          if(pinMode() || instance.isMoving() || !window.matchMedia('(any-hover: hover)').matches) return;
          const hit=nearby(event.point,pointLayers,5);
          setHovered(hit && byId().get(String(hit.properties.incidentId)));
          const neighborhood=props.neighborhoods && instance.queryRenderedFeatures(event.point,{layers:['neighborhood-fill']}).length;
          instance.getCanvas().style.cursor=hit||neighborhood?'pointer':'';
        });
        instance.on('mouseout',()=>setHovered(undefined));
        instance.on('movestart',()=>setHovered(undefined));
        instance.on('click',event=>{
          if(pinMode()) {
            props.onPin([event.lngLat.lng,event.lngLat.lat]);setPinMode(false);return;
          }
          const selected=nearby(event.point,pointLayers,10) ??
            instance.queryRenderedFeatures(event.point,{layers:['neighborhood-fill']})[0];
          setHovered(undefined);
          if(!selected) {props.onCloseIncident();return;}
          if(selected.layer.id==='clusters' && selected.geometry.type==='Point') {
            const center=selected.geometry.coordinates as Point;
            void (instance.getSource('cluster') as GeoJSONSource).getClusterExpansionZoom(selected.properties.cluster_id)
              .then(zoom=>instance.easeTo({center,zoom})).catch(()=>{});
            return;
          }
          if(selected.layer.id==='neighborhood-fill') {
            props.onNeighborhood(String(selected.properties.id));
            return;
          }
          if(selected.layer.id==='stations') {
            const station=props.stations[Number(selected.properties.index)];
            if(station) props.onStation(station);
          } else {
            const incident=byId().get(String(selected.properties.incidentId));
            if(incident) props.onIncident(incident);
          }
        });
        setReady(true);
      });
      onCleanup(()=>{resize.disconnect();instance.remove();});
    } catch {
      setMapError('This browser could not start the interactive map. Incident details remain available below.');
    }
  });
  const source = (id:string, data:FeatureCollection) => (map?.getSource(id) as GeoJSONSource | undefined)?.setData(data);
  createEffect(()=>{
    if(!ready())return;
    setHovered(undefined);
    const data=collection(props.rows.map(row=>feature({type:'Point',coordinates:row.point},{incidentId:row.id,category:categoryOf(row.offense)})));
    source('point',data);
    source('cluster',data);
  });
  createEffect(()=>{
    if(!ready())return;
    const mode=display();
    setHovered(undefined);
    for(const [id,show] of [['heat',mode==='heat'],['raw',mode==='points'],['single',mode==='clusters'],['clusters',mode==='clusters'],['cluster-label',mode==='clusters']] as const) {
      map?.setLayoutProperty(id,'visibility',show?'visible':'none');
    }
  });
  createEffect(()=>{
    if(!ready() || !map)return;
    const shape=props.boundary;
    const lines=props.lines;
    source('area',collection(shape?[feature(shape)]:[]));
    source('route',collection(lines.map(coordinates=>feature({type:'LineString',coordinates}))));
  });
  createEffect(()=>{
    if(!ready() || !map)return;
    source('station',collection(props.stations.map((station,index)=>feature({type:'Point',coordinates:station.point},{index}))));
  });
  createEffect(()=>{
    if(ready())source('neighborhood',props.neighborhoods??collection());
  });
  function marker(place:Place | Incident | undefined, previous:maplibre.Marker|undefined, color:string) {
    previous?.remove();
    if(!place || !map) return undefined;
    const marker=new maplibre.Marker({color}).setLngLat(place.point).addTo(map);
    marker.getElement().classList.add('study-marker');
    return marker;
  }
  createEffect(()=>{if(ready()) mapMarker=marker(props.place,mapMarker,'#067b74');});
  createEffect(()=>{if(ready()) destMarker=marker(props.destination,destMarker,'#4553a1');});
  createEffect(()=>{if(ready()) selectedMarker=marker(props.selected,selectedMarker,'#ac3554');});
  createEffect(()=>{
    if(!ready() || !map) return;
    const points=props.lines.flat();
    const area=props.boundary;
    if(area) points.push(...(area.type==='Polygon'?area.coordinates.flat():area.coordinates.flat(2)).map(p=>p as Point));
    if(props.place) points.push(props.place.point);
    if(points.length>1) {
      const bounds=new maplibre.LngLatBounds(points[0],points[0]);
      for(const point of points) bounds.extend(point);
      map.fitBounds(bounds,{padding:56,maxZoom:16,duration:450});
    } else if(points.length) map.easeTo({center:points[0],zoom:14,duration:450});
  });
  createEffect(()=>{
    if(!ready() || !map) return;
    const dropPin=pinMode();
    if(dropPin)setHovered(undefined);
    map.getCanvas().style.cursor=dropPin?'crosshair':'';
  });
  return <section class="map-frame" aria-label="Interactive crime map" onKeyDown={event=>{
    if(event.key==='Escape') {setHovered(undefined);props.onCloseIncident();}
  }}>
    <div class="map-canvas" ref={element}/>
    <div class="map-actions">
      <div class="segments map-switch" aria-label="Incident display">
        <button aria-pressed={display()==='clusters'} onClick={()=>setDisplay('clusters')}>Clusters</button>
        <button aria-pressed={display()==='points'} onClick={()=>setDisplay('points')}>Points</button>
        <button aria-pressed={display()==='heat'} onClick={()=>setDisplay('heat')}>Heatmap</button>
      </div>
      <button class="subtle pin-button" aria-pressed={pinMode()} disabled={!ready()} onClick={()=>setPinMode(!pinMode())}>{pinMode()?'Click map to place pin':'Drop a pin'}</button>
    </div>
    <Show when={!ready() || mapError()}><div class="map-message" role="status">{mapError()||'Loading street map…'}</div></Show>
    <Show when={preview()}>{incident=>
      <div class="map-incident" classList={{'map-incident-preview':!pinned()}}>
        <IncidentDetails incident={incident()} center={props.center} onMap close={pinned()?()=>{
          setHovered(undefined);props.onCloseIncident();
        }:undefined}/>
      </div>
    }</Show>
    <div class="map-key"><span><i class="dot violent"/>Violent</span><span><i class="dot property"/>Property</span><span><i class="dot other"/>Other</span></div>
  </section>;
}
