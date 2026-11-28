// Isolated verification only. This module never feeds values into the acoustic executor.
import type { Bit } from './acoustic';
import { inputValues, type Circuit } from './circuit';
export function digitalReference(circuit:Circuit,a:number,b:number) {
  const values=inputValues(a,b,circuit.outputs.length / 2);
  for(const gate of circuit.gates){ const [a,b]=gate.inputs.map(id=>values[id] as number); let output:number;
    switch(gate.type){case 'AND':output=a&b;break;case 'OR':output=a|b;break;case 'XOR':output=a^b;break;case 'NOT':output=1-a;}
    values[gate.id]=output as Bit;
  }
  return {values,product:a*b};
}
export function descendants(circuit:Circuit,id:string) {
  const affected=new Set([id]); for(const gate of circuit.gates) if(gate.inputs.some(input=>affected.has(input))) affected.add(gate.id); return affected;
}
