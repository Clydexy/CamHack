import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, Handle, MiniMap, Position, ReactFlow, useReactFlow, ReactFlowProvider, type NodeProps, type Node, type Edge } from '@xyflow/react';
import { Activity, AudioLines, Check, ChevronDown, CircleHelp, Crosshair, Expand, FastForward, FlaskConical, Play, RotateCcw, Settings2, SkipForward, Volume2, VolumeX, Waves, Zap, Pause, Music } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import './style.css';
import { idealConfig, SimulatedAcousticBackend, spectrum, type AcousticConfig, type Bit } from './engine/acoustic';
import { buildMultiplier, evaluateGate, inputValues, readOutput, type Trace, type Gate } from './engine/circuit';
import { descendants, digitalReference } from './engine/reference';
import { Waveform } from './Waveform';
import { stopPhysicalRun, streamPhysicalRun, toPhysicalTrace } from './physical';
import { publishRun } from './shared/runStore';
import { playTones, setVolume, softVoice, stopAudio, type Voice } from './shared/audio';
// The fixed carrier is heard two octaves lower as a short soft mallet; the simulation still runs at the carrier.
const carrierVoice: Voice = { ...softVoice, transpose: 0.25, decayMs: 110 };
import { streamTool } from './shared/bridge';
import { noteName } from './shared/music';
import { FIXED, gateTone, noteConfig, noteLevels, toMelodyTrace, tuneOptions, tuneSchedule, type NoteLevels } from './tune';
const backend=new SimulatedAcousticBackend();
const label=(id:string)=>id.startsWith('p')?`PP ${id.slice(1)}`:id.toUpperCase().replace('_','·');
type GateData={physical:boolean;primitives:Gate[];outputBits:(Bit|null|undefined)[];inputBits:(Bit|null|undefined)[];title:string;kind:string;entries:Trace[];selected:boolean;divergent:boolean;affected:boolean;disturbed:boolean;ready:boolean;executing:boolean;expanded:boolean;onExpand?:()=>void;onInspect:(id:string)=>void};
function CircuitNode({data}:NodeProps<Node<GateData>>) {
 const last=data.entries.at(-1);const invalid=last?.status==='invalid';
 return <div className={`gate-node ${data.selected?'selected':''} ${data.divergent?'divergent':''} ${data.affected?'affected':''} ${data.executing?'executing':''} ${last?'done':''}`}>
 <Handle type="target" position={Position.Top}/><div className="gate-top"><span className={`gate-symbol ${data.kind==='PP'?'cyan':'purple'}`}>{data.kind==='PP'?'&':'Σ'}</span><span>{data.title}</span><span className={`node-status ${invalid?'red':last?'green':''}`}>{invalid?'!':last?<Check size={12}/>:data.executing?'~':data.ready?'◉':'·'}</span></div>
 <div className="gate-desc">{data.kind==='PP'?'AND · PARTIAL PRODUCT':data.kind==='HA'?'HALF ADDER':data.kind==='FA'?'FULL ADDER':data.kind} {data.disturbed&&<Zap size={11} color="#ffb65c"/>}</div>
 <Waveform samples={last?.capture?.microphone} preview={data.physical} limit={384} height={25} color={data.divergent?'#ff6a7f':data.kind==='PP'?'#64cdea':'#a58afa'}/>
 <div className="gate-bottom"><span>{data.inputBits.map(v=>v??'—').join(' · ')} <span className="muted">›</span> <b>{data.outputBits.map(v=>v??'—').join(' / ')}</b></span><span>{last?.capture?.measurement.valid?`${last.capture.measurement.amplitude.toFixed(2)} A`:'WAITING'}</span></div>
 {data.onExpand&&<button className="expand-group nodrag" onClick={e=>{e.stopPropagation();data.onExpand?.();}}>{data.expanded?'− Collapse primitives':`+ ${data.kind==='HA'?2:5} primitive gates`}</button>}
 {data.expanded&&<div className="primitive-list nodrag">{data.primitives.map(g=>{const t=data.entries.find(t=>t.gate.id===g.id);return <button key={g.id} title={g.id} onClick={e=>{e.stopPropagation();data.onInspect(g.id);}}>{g.type}<span>{t?t.output??'!':'—'}</span><small>{t?.capture?.measurement.amplitude.toFixed(2)??'—'} A</small></button>;})}</div>}
 <Handle type="source" position={Position.Bottom}/></div>;
}
const nodeTypes={acoustic:CircuitNode};
function Range({label,value,min=0,max=360,step=1,unit='',onChange}:{label:string;value:number;min?:number;max?:number;step?:number;unit?:string;onChange:(v:number)=>void}) {return <label className="range-label"><span>{label}<b>{Number.isInteger(value)?value:value.toFixed(2)}{unit}</b></span><input type="range" min={min} max={max} step={step} value={value} onChange={e=>onChange(+e.target.value)}/></label>;}
export default function App({active=true}:{active?:boolean}){
 const [width,setWidth]=useState(4);
 const [carriers,setCarriers]=useState(1);
 const circuit=useMemo(()=>buildMultiplier(width),[width]);
 const gatesById=useMemo(()=>new Map(circuit.gates.map(gate=>[gate.id,gate])),[circuit]);
 const maxOperand=2**width-1;
 const [activeGates,setActiveGates]=useState<string[]>([]);
 const [a,setA]=useState(13),[b,setB]=useState(11),[config,setConfig]=useState({...idealConfig});
 const [traces,setTraces]=useState<Trace[]>([]),[running,setRunning]=useState(false),[selected,setSelected]=useState('p00.and1'),[speed,setSpeed]=useState(72),[expanded,setExpanded]=useState<Set<string>>(new Set()),[reference,setReference]=useState(true),[local,setLocal]=useState(false),[overrides,setOverrides]=useState<Record<string,Partial<AcousticConfig>>>({}),[advanced,setAdvanced]=useState(false),[calibration,setCalibration]=useState(''),[demo,setDemo]=useState('Perfect synchronisation');
 const [physical,setPhysical]=useState(false);
 // Musical carriers: each gate sounds the next note of a song. Sound is the browser playback of a simulated run.
 const [tune,setTune]=useState('jingle'),[sound,setSound]=useState(false),[volume,setVolumeLevel]=useState(0.2),[beatMs,setBeatMs]=useState(320);
 const schedule=useMemo(()=>tuneSchedule(circuit,tune,physical),[circuit,tune,physical]);
 const scheduleRef=useRef(schedule);scheduleRef.current=schedule;const soundRef=useRef(sound);soundRef.current=sound;const beatRef=useRef(beatMs);beatRef.current=beatMs;
 const speedRef=useRef(72);const played=useRef(false);
 const silence=useCallback(()=>{if(played.current)stopAudio();played.current=false;},[]);
 const [hardwareAvailable,setHardwareAvailable]=useState(false);
 const [hardwareStatus,setHardwareStatus]=useState<'idle'|'calibrating'|'running'|'complete'|'stopped'|'error'>('idle');
 const [hardwareError,setHardwareError]=useState('');
 const [followLive,setFollowLive]=useState(true);
 const [summary,setSummary]=useState<Record<string,unknown>>();
 const followRef=useRef(true);
 const traceList=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(physical&&followLive&&traceList.current){
   traceList.current.scrollLeft=traceList.current.scrollWidth;
  }
 },[physical,followLive,traces.length]);
 const physicalRun=useRef<{ id:string; controller:AbortController } | null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  fetch('/api/physical',{signal:controller.signal}).then(async response=>{
   if(response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
    setHardwareAvailable((await response.json()).available===true);
   }
  }).catch(()=>undefined);
  return ()=>controller.abort();
 },[]);
 useEffect(()=>{
  const stop=()=>{
   const active=physicalRun.current;
   if(active){active.controller.abort();void stopPhysicalRun(active.id).catch(()=>undefined);}
  };
  window.addEventListener('pagehide',stop);
  return ()=>window.removeEventListener('pagehide',stop);
 },[]);
 function inspect(id:string){followRef.current=false;setFollowLive(false);setSelected(id);}
 const pendingRun=useRef(false);const cursor=useRef(0),values=useRef(inputValues(a,b,width)),busy=useRef(false),epoch=useRef(0);const configRef=useRef(config);configRef.current=config;const overridesRef=useRef(overrides);overridesRef.current=overrides;
 const referenceRun=useMemo(()=>digitalReference(circuit,a,b),[circuit,a,b]);
 const byId=useMemo(()=>new Map(traces.map(t=>[t.gate.id,t])),[traces]);
 const firstError=traces.find(t=>t.output!==null&&t.output!==referenceRun.values[t.gate.id]);
 const affected=useMemo(()=>firstError?descendants(circuit,firstError.gate.id):new Set<string>(),[circuit,firstError]);
 const current=byId.get(selected);const finished=traces.length===circuit.gates.length&&(!physical||hardwareStatus==='complete');const result=finished?readOutput(circuit,values.current):null;
 const reset=useCallback(()=>{epoch.current++;cursor.current=0;values.current=inputValues(a,b,width);setTraces([]);setActiveGates([]);setRunning(false);setHardwareStatus('idle');setHardwareError('');setSummary(undefined);silence();},[a,b,width,silence]);
 // Other tabs visualise the latest run through the shared store.
 useEffect(()=>{publishRun({circuit,traces,a,b,width,physical,carriers,running,summary});},[circuit,traces,a,b,width,physical,carriers,running,summary]);
 useEffect(()=>{reset();if(pendingRun.current){pendingRun.current=false;setRunning(true);}},[reset]);
 const step=useCallback(async()=>{
  if(busy.current||cursor.current>=circuit.gates.length)return;busy.current=true;const token=epoch.current;const gate=circuit.gates[cursor.current];
  const note=scheduleRef.current?.gates[cursor.current];
  const base={...configRef.current,...overridesRef.current[gate.id],seed:configRef.current.seed+cursor.current};
  try {const trace=await evaluateGate(gate,values.current,note?noteConfig(base,note.frequency):base,backend);
  if(token!==epoch.current)return;values.current[gate.id]=trace.output;cursor.current++;setTraces(prev=>[...prev,trace]);if(cursor.current===circuit.gates.length)setRunning(false);
  if(soundRef.current){const tone=gateTone(trace,note?.frequency??base.frequency);if(tone){if(note)playTones([tone],note.beats*beatRef.current,undefined,softVoice);else playTones([tone],Math.max(220,420-speedRef.current*4),undefined,carrierVoice);played.current=true;}}
  }finally{busy.current=false;}
 },[circuit]);
 speedRef.current=speed;
 useEffect(()=>{if(!running||physical||schedule)return;const timer=window.setInterval(()=>void step(),Math.max(18,420-speed*4));return()=>clearInterval(timer);},[running,speed,step,physical,schedule]);
 // With a tune, the next gate waits for the previous note to finish, so the run keeps the song's rhythm.
 useEffect(()=>{if(!running||physical||!schedule)return;const previous=schedule.gates[traces.length-1];const timer=window.setTimeout(()=>void step(),previous?previous.beats*beatMs:0);return()=>clearTimeout(timer);},[running,physical,schedule,traces.length,beatMs,step]);
 useEffect(()=>{if(!active){silence();if(!physical)setRunning(false);}},[active,physical,silence]);
 useEffect(()=>{if(!running)silence();},[running,silence]);
 useEffect(()=>silence,[silence]);
 function toggleSound(){if(sound)silence();else setVolume(volume);setSound(!sound);}
 async function runPhysical(){
  if(physicalRun.current)return;
  reset();
  const run={id:crypto.randomUUID(),controller:new AbortController()};
  physicalRun.current=run;
  setRunning(true);
  setHardwareStatus('calibrating');
  try {
   if(tune!==FIXED){await runMelody(run);return;}
   await streamPhysicalRun(a,b,width,carriers,run.id,run.controller.signal,event=>{
    if(event.event==='batch'){
     setActiveGates(event.gates);
     setHardwareStatus('running');
    }else if(event.event==='gate'){
     const gate=gatesById.get(event.gate);
     if(!gate || values.current[gate.id]!==undefined ||
        gate.inputs.length!==event.inputs.length ||
        gate.inputs.some((wire,index)=>values.current[wire]!==event.inputs[index])) {
      throw new Error('The hardware trace diverged from the displayed circuit wiring.');
     }
     const trace=toPhysicalTrace(event,gate);
     values.current[gate.id]=trace.output;
     cursor.current++;
     setTraces(previous=>[...previous,trace]);
     setHardwareStatus('running');
     if(followRef.current)setSelected(gate.id);
    }else if(event.event==='complete'){
     if(event.gates_completed!==cursor.current || event.decimal!==readOutput(circuit,values.current)) {
      throw new Error('The physical result does not match the received gate trace.');
     }
     setHardwareStatus('complete');
     setSummary({...event});
    }
   });
  }catch(error){
   if(!run.controller.signal.aborted){
    setHardwareStatus('error');
    setHardwareError(error instanceof Error?error.message:String(error));
   }
  }finally{
   if(physicalRun.current===run){physicalRun.current=null;setActiveGates([]);setRunning(false);}
  }
 }
 // A tune on hardware: tools/feature_melody.py plays every gate on its note through the speakers.
 async function runMelody(run:{id:string;controller:AbortController}){
  let levels=new Map<number,NoteLevels>();
  setActiveGates([circuit.gates[0].id]);
  await streamTool('melody',{a,b,width,song:tune},run.id,run.controller.signal,event=>{
   if(event.event==='calibrated'){levels=noteLevels(event);setHardwareStatus('running');}
   else if(event.event==='gate'){
    const gate=gatesById.get(String(event.gate));
    if(!gate||Number(event.index)!==cursor.current||values.current[gate.id]!==undefined||
       !Array.isArray(event.inputs)||gate.inputs.some((wire,index)=>values.current[wire]!==(event.inputs as unknown[])[index])){
     throw new Error('The hardware trace diverged from the displayed circuit wiring.');
    }
    const trace=toMelodyTrace(event,gate,levels);
    values.current[gate.id]=trace.output;
    cursor.current++;
    setTraces(previous=>[...previous,trace]);
    setActiveGates(circuit.gates[cursor.current]?[circuit.gates[cursor.current].id]:[]);
    setHardwareStatus('running');
    if(followRef.current)setSelected(gate.id);
   }else if(event.event==='complete'){
    if(event.gates_completed!==cursor.current||event.product!==readOutput(circuit,values.current)){
     throw new Error('The physical result does not match the received gate trace.');
    }
    setHardwareStatus('complete');
    setSummary({...event});
   }
  });
 }
 async function stopRun(){
  const active=physicalRun.current;
  if(!active)return;
  try {
   const response=await stopPhysicalRun(active.id);
   if(!response.ok)throw new Error('Unable to stop the physical run.');
   active.controller.abort();
   setHardwareError('');
   setHardwareStatus('stopped');
  }catch(error){
   setHardwareError(error instanceof Error?error.message:String(error));
  }
 }
 function resize(next:number){
  setWidth(next);
  setA(Math.min(a,2**next-1));
  setB(Math.min(b,2**next-1));
  setSelected('p00.and1');
  setExpanded(new Set());
 }
 function run(){if(finished)reset();setRunning(true);}
 function update<K extends keyof AcousticConfig>(key:K,value:AcousticConfig[K]){setConfig(c=>({...c,[key]:value}));}
 function phaseChange(value:number){if(local)setOverrides(prev=>({...prev,[selected]:{...prev[selected],phase:value}}));else update('phase',value);}
 function preset(kind:string){reset();pendingRun.current=a!==13||b!==11;setA(13);setB(11);setConfig({...idealConfig});setOverrides({});setDemo(kind);setLocal(false);
 if(kind==='Computational collapse')setConfig({...idealConfig,phase:125});
 if(kind==='Localised corruption'){setOverrides({'p02.and1':{phase:180}});setSelected('p02.and1');setLocal(true);}
 if(kind==='Wave inspection'){setSelected('ha1_0.xor1');setExpanded(new Set(['ha1_0']));}
 if(!pendingRun.current)setRunning(true);
 }
 const nodes:Node<GateData>[]=[]; const edges:Edge[]=[];const groupFor=new Map(circuit.gates.map(g=>[g.id,g.group]));
 for(let i=0;i<2*width;i++)nodes.push({id:`input${i}`,position:{x:i*174,y:0},type:'default',data:{label:<span className="input-node-label">{i<width?'A':'B'}<sub>{i%width}</sub><b>{((i<width?a:b)>>(i%width))&1}</b></span>} as never,className:'input-flow',selectable:false});
 const rowCounts:Record<number,number>={};
 for(const group of circuit.groups){const isPP=group.kind==='PP';const x=group.column*174;let y:number;
 if(isPP)y=90+group.row*120;else{const row=rowCounts[group.column]??0;rowCounts[group.column]=row+1;y=(width-4)*120+620+row*150;}
 const entries=group.gates.map(id=>byId.get(id)).filter((t):t is Trace=>!!t);const isSelected=group.gates.includes(selected);
 nodes.push({id:group.id,type:'acoustic',position:{x,y},data:{physical,primitives:circuit.gates.filter(g=>g.group===group.id),outputBits:group.outputs.map(id=>values.current[id]),inputBits:group.inputs.map(id=>values.current[id]),title:label(group.id),kind:group.kind,entries,selected:isSelected,divergent:reference&&entries.some(t=>t.output!==null&&t.output!==referenceRun.values[t.gate.id]),affected:reference&&group.gates.some(id=>affected.has(id)),disturbed:group.gates.some(id=>overrides[id]?.phase),ready:group.inputs.every(id=>values.current[id]!=null),executing:running&&(physical?group.gates.some(id=>activeGates.includes(id)):circuit.gates[cursor.current]?.group===group.id),expanded:expanded.has(group.id),onExpand:isPP?undefined:()=>setExpanded(prev=>{const next=new Set(prev);next.has(group.id)?next.delete(group.id):next.add(group.id);return next;}),onInspect:inspect}});
 group.inputs.forEach((input,index)=>{const parent=groupFor.get(input);const source=parent??`input${input.startsWith('a')?+input[1]:+input[1]+width}`;if(source===group.id)return;
 const active=values.current[input]!=null;const error=reference&&affected.has(input);edges.push({id:`${group.id}-${index}`,source,target:group.id,type:'smoothstep',animated:running&&active,style:{stroke:error?'#f36c83':active?'#4398b8':'#263447',strokeWidth:active?1.6:1,opacity:active?0.85:0.5}});});
 }
 const outputY=(width-4)*120+690+Math.max(3,...Object.values(rowCounts))*150;
 for(let i=0;i<2*width;i++){const output=circuit.outputs[i];nodes.push({id:`out${i}`,position:{x:i*174,y:outputY},data:{label:<span className="output-node-label">P<sub>{i}</sub><b>{values.current[output]??'—'}</b></span>} as never,className:`output-flow ${finished?'resolved':''}`,selectable:false});edges.push({id:`out-edge${i}`,source:groupFor.get(output)!,target:`out${i}`,type:'smoothstep',animated:running,style:{stroke:reference&&affected.has(output)?'#f36c83':'#57bd9e',opacity:0.65}});}
 const bins=useMemo(()=>current?.capture?spectrum(physical ? current.capture.microphone.map(sample=>sample/(current.capture!.calibrationScale??1)) : current.capture.microphone,current.capture.config):[],[current,physical]);
 const phase=local?(overrides[selected]?.phase??0):config.phase;
 const dirty=config.phase!==0||config.drift!==0||config.jitter!==0||config.noise>0||config.rightGain!==1||config.leftGain!==1||config.leftMuted||config.rightMuted||config.microphoneFailed||Object.keys(overrides).length>0;
 return <div className="workstation">
 <header className="topbar"><a className="brand" href="#"><AudioLines size={27}/><span>PHASE<span className="slashes">//</span>SHIFT<small>ACOUSTIC COMPUTING LAB</small></span></a><div className="backend"><span className="status-dot"/>{physical?'PHYSICAL ACOUSTIC COMPUTATION':'SIMULATED ACOUSTIC COMPUTATION'}</div><div className={`sync ${dirty?'warning':''}`}><Activity size={14}/>{physical?(hardwareStatus==='calibrating'?'CALIBRATING':hardwareStatus==='error'?'HARDWARE ERROR':'MACBOOK AUDIO'):dirty?'OUT OF SYNC':'SYNCHRONISED'}</div><div className="top-progress"><span>{physical&&hardwareStatus==='calibrating'?'CALIBRATING':running?'EXECUTING':finished?'EXECUTION COMPLETE':'SYSTEM READY'}</span><div><i style={{width:`${traces.length/circuit.gates.length*100}%`}}/></div></div><span className="gate-count">{String(traces.length).padStart(2,'0')}<span> / {circuit.gates.length} GATES</span></span><button className="icon-button" title="Signal settings" disabled={physical} onClick={()=>setAdvanced(v=>!v)}><Settings2 size={18}/></button></header>
 <div className="workspace-body"><aside className="controls-panel"><div className="panel-heading"><span>CONTROL ROOM</span><span className="tiny-tag">{width} × {width} BIT</span></div><section className="backend-mode"><div className="section-label">COMPUTE BACKEND</div><div className="scope-toggle"><button disabled={running} className={!physical?'active':''} onClick={()=>{reset();setPhysical(false);}}>Simulated</button><button disabled={running||!hardwareAvailable} className={physical?'active':''} onClick={()=>{reset();setPhysical(true);followRef.current=true;setFollowLive(true);}}>MacBook audio</button></div>{!hardwareAvailable&&<p className="hardware-copy">Start the local audio bridge to enable hardware mode.</p>}</section>
<section className="tune-section"><div className="section-label"><span className="with-icon"><Music size={14}/> CARRIER TONES</span><span>{schedule?'ONE NOTE PER GATE':'SINGLE TONE'}</span></div><label className="width-control"><span>Carrier</span><select aria-label="Carrier tones" value={tune} disabled={running} onChange={event=>{reset();setTune(event.target.value);}}>{tuneOptions.map(option=><option key={option.id} value={option.id}>{option.title}</option>)}</select></label>{!physical&&<div className="tune-sound"><button className={`secondary-button ${sound?'active':''}`} aria-pressed={sound} onClick={toggleSound}>{sound?<Volume2 size={13}/>:<VolumeX size={13}/>} Sound {sound?'on':'off'}</button>{sound&&<Range label="Volume" value={volume} max={1} step={0.05} onChange={v=>{setVolumeLevel(v);setVolume(v);}}/>}</div>}<p className="hardware-copy">{schedule?(physical?'Each gate plays its note on the speakers for one 512 ms segment. The microphone decodes it at that pitch.':'Each gate is computed on the pitch of the next note, so the run plays the tune. Inputs that are 0 leave their speaker silent.'):(physical?'Every gate uses the same carrier.':`Every gate uses ${config.frequency} Hz${sound?`, heard two octaves lower (${config.frequency/4} Hz)`:''}.`)}</p></section><section><label className="width-control"><span>Operand bit width</span><select value={width} disabled={running} onChange={event=>resize(+event.target.value)}>{[4,5,6,7,8].map(bits=><option key={bits} value={bits}>{bits} × {bits} bits</option>)}</select></label><div className="section-label">OPERANDS <span>UNSIGNED INTEGER</span></div>{([['A',a,setA],['B',b,setB]] as const).map(([name,value,setter])=><div className="operand" key={name}><div className="operand-head"><span className={`operand-badge ${name==='B'?'amber':''}`}>{name}</span><label>{name==='A'?'Multiplicand':'Multiplier'}<input aria-label={`Operand ${name}`} type="number" min={0} max={maxOperand} disabled={physical&&running} value={value} onChange={e=>setter(Math.max(0,Math.min(maxOperand,Math.floor(+e.target.value))))}/></label></div><div className={`bit-switches ${name==='B'?'amber':''}`}>{Array.from({length:width},(_,index)=>width-1-index).map(i=><button key={i} disabled={physical&&running} onClick={()=>setter(value^(1<<i))} aria-label={`Toggle ${name} bit ${i}`} className={(value>>i)&1?'on':''}><small>2<sup>{i}</sup></small>{(value>>i)&1}</button>)}</div></div>)}{physical?<div className="execution-buttons"><button className="execute" onClick={()=>running?void stopRun():void runPhysical()}>{running?<Pause size={16}/>:<Play size={16}/>} {running?'Stop run':'Run on MacBook'}</button><button title="Reset execution" disabled={running} onClick={reset}><RotateCcw size={16}/></button></div>:<><div className="execution-buttons"><button className="execute" onClick={()=>running?setRunning(false):run()}>{running?<Pause size={16}/>:<Play size={16}/>} {running?'Pause':traces.length&&!finished?'Resume':'Execute circuit'}</button><button title="Step one primitive gate" onClick={()=>{setRunning(false);void step();}}><SkipForward size={17}/></button><button title="Reset execution" onClick={reset}><RotateCcw size={16}/></button></div>{schedule?<Range label="Tempo" value={Math.round(60000/beatMs)} min={60} max={360} step={4} unit=" bpm" onChange={v=>setBeatMs(60000/v)}/>:<Range label="Execution speed" value={speed} max={100} unit="%" onChange={setSpeed}/>}</>}</section>
 {physical?<section className="hardware-panel"><div className="section-label"><span className="with-icon"><Waves size={14}/> PHYSICAL AUDIO</span></div><dl className="signal-metadata"><div><dt>Carrier bank</dt><dd>{schedule?tuneOptions.find(option=>option.id===tune)?.title:carriers===1?'2.2 kHz':'Calibrated tones'}</dd></div><div><dt>Capture rate</dt><dd>48 kHz</dd></div></dl>{!schedule&&<><label className="width-control carrier-control"><span>Simultaneous frequencies</span><select value={carriers} disabled={running} onChange={event=>{reset();setCarriers(+event.target.value);}}>{Array.from({length:26},(_,i)=>i+1).map(count=><option key={count} value={count}>{count} {count===1?'frequency':'frequencies'}</option>)}</select></label><p className="hardware-copy">Up to {carriers} ready {carriers===1?'gate':'gates'} per measurement. Room noise may limit larger runs.</p></>}<p className="hardware-copy" role="status">{hardwareStatus==='calibrating'?'Measuring the speakers and room noise…':hardwareStatus==='running'?'Decoding gates from the live microphone.':hardwareStatus==='complete'?'Physical capture complete.':hardwareStatus==='stopped'?'Run stopped. Captured gates are still available.':'Starting a run plays tones and records the built-in microphone.'}</p>{hardwareError&&<p className="hardware-error" role="alert">{hardwareError}</p>}<label className="check-label"><input type="checkbox" checked={followLive} onChange={event=>{followRef.current=event.target.checked;setFollowLive(event.target.checked);if(event.target.checked&&traces.length)setSelected(traces.at(-1)!.gate.id);}}/> Follow live gate</label></section>:<><section><div className="section-label"><span className="with-icon"><Waves size={14}/> INTERFERENCE</span><span className={dirty?'amber-text':'green-text'}>{dirty?'DISTURBED':'NOMINAL'}</span></div><div className="scope-toggle"><button className={!local?'active':''} onClick={()=>setLocal(false)}>Entire circuit</button><button className={local?'active':''} onClick={()=>setLocal(true)}>Selected gate</button></div>{local&&<p className="scope-description">Target: {selected}</p>}<Range label="Phase offset" value={phase} unit="°" onChange={phaseChange}/><div className="range-endpoints"><span>0° · IN PHASE</span><span>180° · INVERTED</span></div><Range label="Background noise" value={config.noise} max={1} step={0.01} unit=" A" onChange={v=>update('noise',v)}/><Range label="Right speaker gain" value={config.rightGain} max={2} step={0.01} unit="×" onChange={v=>update('rightGain',v)}/><div className="speaker-controls">{(['left','right'] as const).map(side=>{const key=side==='left'?'leftMuted':'rightMuted';return <button key={side} className={config[key]?'muted-channel':''} onClick={()=>update(key,!config[key])}>{config[key]?<VolumeX size={15}/>:<Volume2 size={15}/>} {side==='left'?'L':'R'} <span>{config[key]?'MUTED':'ACTIVE'}</span></button>;})}</div><button className="resync" onClick={()=>preset('Recovery')}><Crosshair size={15}/> Resynchronise & run</button></section>
 {advanced&&<section className="advanced"><div className="section-label">SIGNAL SETTINGS</div><Range label="Phase drift / capture" value={config.drift} max={180} unit="°" onChange={v=>update('drift',v)}/><Range label="Random phase jitter" value={config.jitter} max={180} unit="°" onChange={v=>update('jitter',v)}/><label className="field-label">Carrier frequency (Hz){schedule&&<small> · set by the tune</small>}<input type="number" min={100} max={10000} disabled={!!schedule} value={config.frequency} onChange={e=>update('frequency',Math.max(100,Math.min(10000,+e.target.value)))}/></label><label className="field-label">Sample rate (Hz)<select value={config.sampleRate} onChange={e=>update('sampleRate',+e.target.value)}><option>24000</option><option>48000</option><option>96000</option></select></label><Range label="Left propagation delay" value={config.leftDelay*1000} max={2} step={0.01} unit="ms" onChange={v=>update('leftDelay',v/1000)}/><Range label="Right propagation delay" value={config.rightDelay*1000} max={2} step={0.01} unit="ms" onChange={v=>update('rightDelay',v/1000)}/><label className="check-label"><input type="checkbox" checked={config.microphoneFailed} onChange={e=>update('microphoneFailed',e.target.checked)}/> Simulate microphone failure</label><button className="secondary-button" onClick={async()=>setCalibration((await backend.calibrate()).message)}><Crosshair size={13}/> Calibrate virtual backend</button>{calibration&&<p className="scope-description">{calibration}</p>}</section>}
 <section className="demo-section"><div className="section-label"><span className="with-icon"><FlaskConical size={14}/> DEMO SCENARIOS</span></div>{['Perfect synchronisation','Computational collapse','Localised corruption','Recovery','Wave inspection'].map((name,i)=><button key={name} className={`demo-button ${demo===name?'active':''}`} onClick={()=>preset(name)}><span className="demo-index">0{i+1}</span>{name}<Play size={11}/></button>)}</section></>}<div className="control-footer"><span className="status-dot"/> {physical?'BUILT-IN SPEAKERS / MICROPHONE':'VIRTUAL ACOUSTIC BACKEND'}<span>v1.0</span></div></aside>
 <main className="center-panel"><div className="circuit-toolbar"><div><span className="eyebrow">LIVE COMPUTATION</span><h1>Interference fabric <span>{width}-bit array multiplier</span></h1></div><label className="reference-toggle"><input type="checkbox" checked={reference} onChange={e=>setReference(e.target.checked)}/> Digital reference</label></div><div className="stage-labels"><span><i className="cyan-dot"/> ENCODE</span><span>INTERFERE & DECODE</span><span><i className="green-dot"/> PROPAGATE</span></div><div className="flow-container"><ReactFlow key={width} nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={(_,node)=>{const group=circuit.groups.find(g=>g.id===node.id);if(group)inspect(group.gates[0]);}} fitView fitViewOptions={{padding:0.13}} minZoom={0.09} maxZoom={1.8} nodesDraggable={false}><Background color="#26354a" gap={22} size={1}/><Controls showInteractive={false}/><MiniMap nodeColor={node=>node.className?.includes('output')?'#4bb69b':node.data.divergent?'#f36c83':'#386778'} maskColor="#080e17cc"/><FitButton/></ReactFlow><div className="fabric-label"><span>ACOUSTIC MULTIPLIER / DAG</span><small>{width**2} partial products · {circuit.groups.filter(g=>g.kind==='HA').length} half adders · {circuit.groups.filter(g=>g.kind==='FA').length} full adders</small></div><div className="graph-legend"><span><i className="cyan-dot"/> Signal</span><span><i className="purple-dot"/> Adder</span><span><i className="red-dot"/> Divergence</span></div></div>
 <div className={`result-bar ${finished&&reference&&result!==referenceRun.product?'has-error':''}`}><div><span className="eyebrow">ACOUSTIC OUTPUT</span><div className={`binary-result ${width>4?'wide-result':''}`}>{Array.from({length:2*width},(_,index)=>2*width-1-index).map(i=><span className={values.current[circuit.outputs[i]]===1?'one':''} key={i}>{values.current[circuit.outputs[i]]??'·'}</span>)}</div></div><span className="result-equals">=</span><div className="decimal-result">{finished?result??'INVALID':'—'}<small>DECIMAL</small></div><div className="result-status">{finished?(result===null?<><span className="red-text">INVALID MEASUREMENT</span><small>Dependent outputs are invalid</small></>:reference&&result!==referenceRun.product?<><span className="red-text"><Zap size={14}/> COMPUTATIONAL DIVERGENCE</span><small>Expected {referenceRun.product} · first: {firstError?.gate.id}</small></>:<><span className="green-text"><Check size={14}/> {reference?'VERIFIED RESULT':'CAPTURE COMPLETE'}</span><small>{reference?'Matches isolated digital reference':'Decoded from microphone samples'}</small></>):<><span>{running?'WAVES IN FLIGHT':'AWAITING EXECUTION'}</span><small>Result emerges from measured signals</small></>}</div></div>
 </main>
 <aside className="inspector"><div className="panel-heading"><span className="with-icon"><Activity size={15}/> SIGNAL INSPECTOR</span><span className="live-label">LIVE</span></div><div className="inspector-content"><div className="selected-gate"><div><span className="eyebrow">SELECTED PRIMITIVE</span><h2>{selected.toUpperCase()}</h2></div><span className="type-tag">{circuit.gates.find(g=>g.id===selected)?.type}</span></div><div className="capture-info"><span>{current?.status==='invalid'?'INVALID CAPTURE':current?'CAPTURED SIGNAL':'AWAITING CAPTURE'}</span><span>{current?.capture?.config.sampleCount??config.sampleCount} SAMPLES</span></div>
 {([{key:'left',name:'INPUT A',color:'#5dd7f3',tag:'LEFT CHANNEL'},{key:'right',name:'INPUT B',color:'#e9b56d',tag:'RIGHT CHANNEL'},{key:'microphone',name:'SUPERPOSITION',color:'#aa8bff',tag:'MICROPHONE'}] as const).map(w=><div className="scope" key={w.key}><div className="scope-label"><span style={{color:w.color}}>{w.name}</span><span>{physical&&w.key!=='microphone'?(carriers>1?'MIXED PLAYBACK':'PLAYBACK BUFFER'):w.tag}</span></div><Waveform samples={current?.capture?.[w.key]} preview={physical} limit={schedule&&!physical?384:undefined} color={w.color} height={64}/></div>)}
 {(physical||schedule)&&current?.capture&&<small className="hardware-copy">First 8 ms shown{physical?' with auto scale':''}{current.capture.config.sampleCount>384?` · full ${Math.round(current.capture.config.sampleCount/current.capture.config.sampleRate*1000)} ms available in trace export`:''}{schedule?` · note ${noteName(current.capture.config.frequency)}`:''}</small>}
 <div className="spectrum-block"><div className="scope-label"><span>FREQUENCY SPECTRUM</span><span>0–{((current?.capture?.config.frequency??(physical?(carriers===1?2200:0):config.frequency))*6/1000).toFixed(1)} kHz</span></div><div className="spectrum">{Array.from({length:49},(_,i)=><i key={i} style={{height:`${Math.max(1,(bins[i]?.amplitude??0)*40)}px`}}/>)}</div><div className="spectrum-axis"><span>0 Hz</span><span>{current?.capture?.config.frequency??(physical?(carriers===1?2200:0):config.frequency)} Hz CARRIER</span><span>6f</span></div></div>
 <div className="decode-card"><div className="section-label">AMPLITUDE DECODER <span>FIXED THRESHOLD</span></div><div className="amplitude-reading"><b>{current?.capture?.measurement.valid?current.capture.measurement.amplitude.toFixed(3):'—'}</b><span>A</span><div className={`decoded-bit ${current?.output===1?'active':''}`}>{current?.output??'—'}<small>DECODED BIT</small></div></div><div className="threshold-track"><i style={{width:`${Math.min(100,(current?.capture?.measurement.amplitude??0)/2.5*100)}%`}}/><span style={{left:`${(current?.capture?.threshold??1.5)/2.5*100}%`}}/></div><div className="threshold-label"><span>0</span><span>THRESHOLD {current?.capture?.threshold??(selected.includes('and')?1.5:0.5)} A</span><span>2.5 A</span></div><p>Measured amplitude {current?.capture?.measurement.valid?(current.capture.measurement.amplitude>current.capture.threshold?'exceeds':'is below'):'compared with'} threshold <span>→ {current?.output??'pending'}</span></p></div>
 <dl className="signal-metadata"><div><dt>Relative phase</dt><dd>{current?.capture?((current.capture.config.phase+(!physical&&(current.gate.type==='XOR'||current.gate.type==='NOT')?180:0))%360).toFixed(1):'—'}°</dd></div><div><dt>Fit confidence</dt><dd>{current?.capture?`${(current.capture.measurement.confidence*100).toFixed(1)}%`:'—'}</dd></div><div><dt>Carrier / sample rate</dt><dd>{current?.capture?.config.frequency??(physical?(carriers===1?2200:0):config.frequency)} / {((current?.capture?.config.sampleRate??config.sampleRate)/1000).toFixed(0)}k Hz</dd></div>{reference&&<div><dt>Isolated reference</dt><dd>{referenceRun.values[selected]} {current&&current.output!==referenceRun.values[selected]?<span className="red-text">DIVERGED</span>:current?<span className="green-text">MATCH</span>:''}</dd></div>}</dl><div className="provenance"><div className="section-label">SIGNAL PROVENANCE</div>{circuit.gates.find(g=>g.id===selected)?.inputs.map((id,i)=><button key={i} disabled={!byId.has(id)} onClick={()=>inspect(id)}><span>CH {i===0?'A':'B'}</span><b>{id}</b><em>{values.current[id]??'—'}</em></button>)}</div><div className="integrity-note"><CircleHelp size={15}/><p>{physical?'Playback buffers and microphone samples from the physical run.':'These are the actual samples used to compute this bit. No digital fallback.'}</p></div></div></aside>
 </div>
 <footer className="timeline"><div className="timeline-top"><span className="with-icon"><FastForward size={15}/> EXECUTION TRACE <b>{traces.length} EVENTS</b></span><span>CHRONOLOGICAL · SELECT AN EVENT TO INSPECT ITS CAPTURE</span><button className="secondary-button" disabled={!traces.length} onClick={()=>{const blob=new Blob([JSON.stringify(traces.map(t=>({...t,capture:t.capture?{...t.capture,left:Array.from(t.capture.left),right:Array.from(t.capture.right),microphone:Array.from(t.capture.microphone)}:null})),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const el=document.createElement('a');el.href=url;el.download='phase-shift-trace.json';el.click();URL.revokeObjectURL(url);}}>Export trace</button></div><div className="trace-list" ref={traceList}>{!traces.length?<div className="empty-trace"><Activity size={22}/><span>Ready to listen.<small>Execute the circuit to capture the computation.</small></span></div>:traces.map((t,i)=><button key={t.gate.id} onClick={()=>inspect(t.gate.id)} className={`trace-event ${selected===t.gate.id?'selected':''} ${reference&&t.output!==null&&t.output!==referenceRun.values[t.gate.id]?'error':''}`}><div><small>{String(i+1).padStart(2,'0')} · {new Date(t.timestamp).toLocaleTimeString('en-GB',{hour12:false})}</small><b>{t.gate.id.toUpperCase()}</b></div><span>{t.gate.type} <em>{t.inputs.join(',')} › {t.output??'INVALID'}</em></span><p>{t.capture?.measurement.valid?`${t.capture.measurement.amplitude.toFixed(3)} A`:'INVALID'}<span>φ {t.capture?.config.phase??'—'}° · {Math.round((t.capture?.measurement.confidence??0)*100)}%</span></p><small className="trace-params">{(physical||schedule)&&t.capture?<>{schedule?`${noteName(t.capture.config.frequency)} · `:''}{t.capture.config.frequency} Hz{t.batch!==undefined?` · batch ${t.batch}`:''} · </>:null}gL {t.capture?.config.leftGain??'—'} · gR {t.capture?.config.rightGain??'—'} · n {t.capture?.config.noise??'—'}</small></button>)}</div></footer><div className="system-footer"><span><span className="status-dot"/> ALL COMPUTATION THROUGH WAVE INTERFERENCE</span><span>OUT OF SYNC HACKATHON <span className="footer-slashes">//</span> PHYSICS IS THE PROCESSOR</span></div>
 </div>;
}
function FitButton(){const {fitView}=useReactFlow();return <button className="fit-button" title="Fit complete multiplier" onClick={()=>void fitView({padding:0.13,duration:400})}><Expand size={14}/> Fit circuit</button>;}
