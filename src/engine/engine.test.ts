import { describe, expect, it } from 'vitest';
import { acousticGate, decode, encode, estimateAmplitude, idealConfig, SimulatedAcousticBackend, type Bit, type GateType } from './acoustic';
import { buildMultiplier, executeCircuit } from './circuit';
const backend=new SimulatedAcousticBackend();
describe('sampled acoustic gates',()=>{
  for(const type of ['AND','OR','XOR'] as GateType[]) for(const a of [0,1] as Bit[]) for(const b of [0,1] as Bit[]) it(`${type}(${a},${b})`,async()=>{
    const expected=type==='AND'?(a&b):type==='OR'?(a|b):(a^b);
    expect((await acousticGate(type,[a,b],idealConfig,backend)).output).toBe(expected);
  });
  for(const a of [0,1] as Bit[]) it(`NOT(${a})`,async()=>expect((await acousticGate('NOT',[a],idealConfig,backend)).output).toBe(1-a));
  it('estimates arbitrary phase and amplitude with a non-integral window',()=>{
    const config={...idealConfig,sampleCount:317,frequency:1731};
    expect(estimateAmplitude(encode(1.7,config,1.3),config).amplitude).toBeCloseTo(1.7,6);
  });
  it('cancels phase-inverted inputs',async()=>expect((await acousticGate('XOR',[1,1],idealConfig,backend)).measurement.amplitude).toBeLessThan(1e-6));
  it('reproduces seeded background noise',async()=>{
    const c={...idealConfig,noise:0.3}; const a=await acousticGate('AND',[1,1],c,backend);const b=await acousticGate('AND',[1,1],c,backend);
    expect(a.microphone).toEqual(b.microphone); expect(a.microphone).not.toEqual((await acousticGate('AND',[1,1],{...c,seed:17},backend)).microphone);
  });
  it('decoder accepts measurements only',()=>{expect(decode({amplitude:1.6,valid:true,confidence:1,residual:0},1.5)).toBe(1);expect(decode({amplitude:8,valid:false,confidence:0,residual:1},0.5)).toBeNull();});
  it('calibrates through the backend',async()=>expect((await backend.calibrate()).ok).toBe(true));
});
describe('adders built from acoustic primitives',()=>{
 for(const a of [0,1] as Bit[]) for(const b of [0,1] as Bit[]) for(const c of [0,1] as Bit[]) it(`full/half adder ${a}${b}${c}`,async()=>{
   const p=(await acousticGate('XOR',[a,b],idealConfig,backend)).output!;
   const g=(await acousticGate('AND',[a,b],idealConfig,backend)).output!;
   expect(p+2*g).toBe(a+b);
   const s=(await acousticGate('XOR',[p,c],idealConfig,backend)).output!;
   const h=(await acousticGate('AND',[p,c],idealConfig,backend)).output!;
   const carry=(await acousticGate('OR',[g,h],idealConfig,backend)).output!;
   expect(s+2*carry).toBe(a+b+c);
 });
});
describe('multiplier integrity',()=>{
 const circuit=buildMultiplier();
 it('evaluates all 256 unsigned operand pairs through waves',async()=>{
  for(let a=0;a<16;a++) for(let b=0;b<16;b++) expect((await executeCircuit(circuit,a,b,idealConfig,backend)).result,`${a} × ${b}`).toBe(a*b);
 });
 it('propagates local corruption and recovers',async()=>{
   const good=await executeCircuit(circuit,13,11,idealConfig,backend);
   const bad=await executeCircuit(circuit,13,11,idealConfig,backend,{'p02.and1':{phase:180}});
   expect(good.result).toBe(143); expect(bad.result).toBe(139);
   expect(bad.trace.some((entry,i)=>entry.gate.group!=='p02' && entry.output!==good.trace[i].output)).toBe(true);
   expect(bad.trace.find(t=>t.gate.id==='p02.and1')?.output).toBe(0);
   expect((await executeCircuit(circuit,13,11,idealConfig,backend)).result).toBe(143);
 });
 it('microphone failure stays invalid throughout dependencies',async()=>{
   const run=await executeCircuit(circuit,13,11,{...idealConfig,microphoneFailed:true},backend);
   expect(run.result).toBeNull();expect(run.trace.every(t=>t.output===null)).toBe(true);
 });
 it('depends on backend samples, never original input values',async()=>{
  const silent={calibrate:()=>backend.calibrate(),transmit:async(left:Float32Array,right:Float32Array)=>({left,right,microphone:new Float32Array(left.length),valid:true})};
  expect((await executeCircuit(circuit,15,15,idealConfig,silent)).result).toBe(0);
 });
});

describe('selectable multiplier widths', () => {
  for (const width of [5, 6, 7, 8]) {
    it(`evaluates the high operand bits and carries at width ${width}`, async () => {
      const circuit = buildMultiplier(width);
      const max = 2 ** width - 1;
      expect(circuit.outputs).toHaveLength(width * 2);
      expect(circuit.groups.filter(group => group.kind === 'PP')).toHaveLength(width ** 2);
      expect((await executeCircuit(circuit, max, max - 2, idealConfig, backend)).result).toBe(max * (max - 2));
    });
  }
});
