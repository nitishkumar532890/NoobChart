(() => {
const ws=window.__ncActiveWorkspace, c=ws?.active?.chart, r=c?.renderer?.renderer||c?.renderer;
if(!r?.bars?.length || r.bars.length < 1000) return 'loading '+r?.bars?.length;
if (!window.audit) {
  window.audit={events:[],start:r.coords.getViewport(),len:r.bars.length};
  audit.tickCount=0; audit.initial=r.bars.at(-1).close;
  c.on?.('bar',()=>{audit.tickCount++});
  audit.vol=r.bars.at(-1).volume;
  audit.before=r.coords.dpr;
  document.addEventListener('visibilitychange',()=>{
    audit.events.push(document.visibilityState);
    if(document.hidden||audit.began) return;
    audit.began=performance.now();
    const el = r.input?.el instanceof HTMLCanvasElement ? r.input.el : r.dataCanvas;
    const rect=el.getBoundingClientRect();
    const times=[];
    const calls={};
    for (const key of ['renderFrame','paintData','computeScales','emitViewportChange','__ncRefreshCrosshairAtPointer','renderCrosshairLayer','paintOverlay']) {
      if (typeof r[key] !== 'function') continue;
      const orig=r[key].bind(r); calls[key]=[];
      r[key]=(...args)=>{ const start=performance.now(); const out=orig(...args); calls[key].push(performance.now()-start); return out;};
    }
    function move(t){
      times.push(performance.now());
      const n=times.length;
      if(n===1) audit.first=times[0]-audit.began;
      el.dispatchEvent(new WheelEvent('wheel',{cancelable:true,bubbles:true,deltaY:n<=120?1.5:-1.5,clientX:rect.left+220,clientY:rect.top+240}));
      if(n===10)audit.viewport=[r.dataCanvas.width,r.dataCanvas.height];if(n===15)audit.gesture=r.coords.dpr; if(n===120)audit.mid=r.coords.getViewport();
      if(n<241)requestAnimationFrame(move);
      else{
        const deltas=times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>a-b);
        audit.stalls=times.slice(1).map((t,i)=>[i,t-times[i]]).filter(z=>z[1]>25);audit.median=deltas[119];audit.p95=deltas[227];audit.slow=deltas.filter(d=>d>25).length;audit.max=deltas.at(-1);
        audit.fps=240000/(times.at(-1)-times[0]);
        audit.calls=Object.fromEntries(Object.entries(calls).map(([k,a])=>[k,[a.length,a.reduce((s,x)=>s+x,0),Math.max(...a)]]));
        audit.end=r.coords.getViewport(); setTimeout(()=>{audit.after=r.coords.dpr; audit.close=r.bars.at(-1).close;audit.lastVol=r.bars.at(-1).volume;audit.done=true;},800);
      }
    }
    requestAnimationFrame(move);
  });
  return "HIDE "+JSON.stringify(audit);
}
return (audit.done ? "DONE ":"")+JSON.stringify(audit);
})()
