import { useEffect, useRef } from 'react';
export function Waveform({ samples, color='#5dd7f3', height=60, range=2.3, preview=false, limit }: {samples?:Float32Array;color?:string;height?:number;range?:number;preview?:boolean;limit?:number}) {
 const ref=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{const canvas=ref.current;if(!canvas)return;const width=canvas.clientWidth;const ratio=window.devicePixelRatio||1;canvas.width=width*ratio;canvas.height=height*ratio;const ctx=canvas.getContext('2d');if(!ctx)return;ctx.scale(ratio,ratio);ctx.clearRect(0,0,width,height);ctx.strokeStyle='#1b2938';ctx.lineWidth=0.6;
 for(let x=0;x<width;x+=width/12){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,height);ctx.stroke();}for(let y=0;y<=height;y+=height/4){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}
 if(!samples)return;
 const count=preview||limit?Math.min(samples.length,limit??384):samples.length;
 const verticalRange=preview?Math.max(0.001,...samples.subarray(0,count).map(Math.abs)):range;
 ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.beginPath();for(let i=0;i<count;i++){const x=i/Math.max(1,count-1)*width;const y=height/2-(Number.isFinite(samples[i])?samples[i]:0)/verticalRange*height*0.43;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}ctx.stroke();
 },[samples,color,height,range,preview,limit]);
 return <canvas ref={ref} style={{width:'100%',height}} aria-label={samples?'Actual captured waveform samples':'Awaiting sampled signal'}/>;
}
