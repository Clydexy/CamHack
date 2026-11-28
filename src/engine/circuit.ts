import { acousticGate, type AcousticBackend, type AcousticConfig, type Bit, type GateCapture, type GateType } from './acoustic';
export interface Gate { id: string; type: GateType; inputs: string[]; group: string; column: number; row: number }
export interface Group { id: string; kind: 'PP' | 'HA' | 'FA'; inputs: string[]; outputs: string[]; gates: string[]; column: number; row: number }
export interface Circuit { gates: Gate[]; groups: Group[]; outputs: string[] }
export function buildMultiplier(width = 4): Circuit {
  const gates: Gate[]=[]; const groups: Group[]=[]; const columns: string[][]=Array.from({length:2 * width + 1},()=>[]);
  const add = (type:GateType, inputs:string[], group:string, column:number, row:number) => {
    const id = `${group}.${type.toLowerCase()}${gates.filter(g=>g.group===group && g.type===type).length+1}`;
    gates.push({ id,type,inputs,group,column,row }); return id;
  };
  for(let j=0;j<width;j++) for(let i=0;i<width;i++) {
    const id=`p${j}${i}`; const inputs=[`a${i}`,`b${j}`]; const out=add('AND',inputs,id,i+j,j);
    columns[i+j].push(out); groups.push({id,kind:'PP',inputs,outputs:[out],gates:[out],column:i+j,row:j});
  }
  const outputs:string[]=[];
  for(let column=0;column<2 * width;column++) {
    let row=0;
    while(columns[column].length>1) {
      const inputs=columns[column].splice(0,columns[column].length>=3?3:2);
      const kind=inputs.length===3?'FA':'HA'; const id=`${kind.toLowerCase()}${column}_${row}`;
      const start=gates.length; const p=add('XOR',inputs.slice(0,2),id,column,row);
      const g=add('AND',inputs.slice(0,2),id,column,row);
      let sum=p, carry=g;
      if(kind==='FA') { sum=add('XOR',[p,inputs[2]],id,column,row); const h=add('AND',[p,inputs[2]],id,column,row); carry=add('OR',[g,h],id,column,row); }
      columns[column].push(sum); columns[column+1].push(carry);
      groups.push({id,kind,inputs,outputs:[sum,carry],gates:gates.slice(start).map(g=>g.id),column,row}); row++;
    }
    outputs.push(columns[column][0]??'zero');
  }
  return {gates,groups,outputs};
}
export function inputValues(a:number,b:number,width=4): Record<string,Bit|null> {
  const values:Record<string,Bit|null>={zero:0};
  for(let i=0;i<width;i++){ values[`a${i}`]=((a>>i)&1) as Bit; values[`b${i}`]=((b>>i)&1) as Bit; } return values;
}
export interface Trace { batch?: number; gate: Gate; inputs: Bit[]; capture: GateCapture | null; output: Bit|null; timestamp: number; status: 'completed'|'invalid' }
export async function evaluateGate(gate:Gate, values:Record<string,Bit|null>, config:AcousticConfig, backend:AcousticBackend):Promise<Trace> {
  const inputs=gate.inputs.map(id=>values[id]);
  if(inputs.some(v=>v==null)) return {gate,inputs:[],capture:null,output:null,timestamp:Date.now(),status:'invalid'};
  const capture=await acousticGate(gate.type,inputs as Bit[],config,backend);
  return {gate,inputs:inputs as Bit[],capture,output:capture.output,timestamp:Date.now(),status:capture.output===null?'invalid':'completed'};
}
export function readOutput(circuit:Circuit,values:Record<string,Bit|null>):number|null {
  const bits=circuit.outputs.map(id=>values[id]);
  return bits.some(b=>b==null)?null:bits.reduce<number>((total,bit,i)=>total+Number(bit)*2**i,0);
}
export async function executeCircuit(circuit:Circuit,a:number,b:number,config:AcousticConfig,backend:AcousticBackend, overrides:Record<string,Partial<AcousticConfig>>={}) {
  const values=inputValues(a,b,circuit.outputs.length / 2); const trace:Trace[]=[];
  for(const gate of circuit.gates) { const entry=await evaluateGate(gate,values,{...config,...overrides[gate.id],seed:config.seed+trace.length},backend); values[gate.id]=entry.output; trace.push(entry); }
  return {values,trace,result:readOutput(circuit,values)};
}
