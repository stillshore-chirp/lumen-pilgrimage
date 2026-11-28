import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { installLatencyObserver } from './exploration-ui-measurement/observer.mjs';

function harness(observer) {
  let clock=100;
  class Element {
    value='off';
    closest() { return this; }
    getAttribute() { return this.value; }
  }
  const element=new Element(),listeners=new Map(),observers=[];
  class PerformanceObserver {
    static supportedEntryTypes=['event','long-animation-frame'];
    constructor(callback) { this.callback=callback;observers.push(this); }
    observe(options) { this.type=options.type; }
  }
  const window={addEventListener(type,callback){listeners.set(type,callback);},
    requestAnimationFrame(callback){queueMicrotask(()=>{clock+=16;callback(clock);});return 1;}};
  const context=vm.createContext({window,Element,PerformanceObserver,
    performance:{now:()=>clock},document:{querySelector:()=>element},
    MutationObserver:class {observe(){}disconnect(){}},queueMicrotask,
    setTimeout(callback,ms=0){queueMicrotask(()=>{clock+=ms;callback();});return 1;}});
  vm.runInContext(`(${observer.toString()})();`,context);
  const event=(fields={})=>({name:'click',startTime:clock,duration:16,
    processingStart:clock+.2,processingEnd:clock+.6,interactionId:1,...fields});
  return {
    event,
    deliver(entries){observers.find(o=>o.type==='event').callback({getEntries:()=>entries});},
    arm(){element.value='off';window.__uiLatency.arm({id:'choice',target:'#choice',feedback:'#choice',root:'#root',kind:'attr',attribute:'data-state',expected:'on'});},
    input(){clock+=1;element.value='on';listeners.get('click')({target:element,type:'click',timeStamp:clock,isTrusted:true});},
    finish(){return window.__uiLatency.finish(0);},
  };
}

let stage='setup';
async function main() {
  const outside=Array.from({length:12050},()=>({name:'pointerenter',startTime:50,duration:24,
    processingStart:50.1,processingEnd:50.1,interactionId:0}));
  stage='setup-buffer-reset';
  const h=harness(installLatencyObserver);
  h.deliver(outside);h.arm();h.input();
  h.deliver([h.event(),h.event({interactionId:0,name:'mouseenter'}),h.event({startTime:99})]);
  const first=await h.finish();
  assert.equal(first.semanticReached,true);assert.equal(first.interactions.length,1);
  assert.equal(first.collection.ignoredOutsideSample.event,12050);
  assert.equal(first.collection.beforeWindow,1);assert.equal(first.collection.zeroInteractionId,1);
  assert.equal(first.invalidReason,undefined);assert.equal(first.collection.storedEvents,2);
  stage='next-sample-buffer-reset';
  h.deliver(outside);h.arm();h.input();h.deliver([h.event({interactionId:2})]);
  const second=await h.finish();
  assert.equal(second.interactions.length,1);assert.equal(second.interactions[0].interactionId,2);
  assert.equal(second.collection.storedEvents,1);assert.equal(second.invalidReason,undefined);

  stage='explicit-overflow';
  const over=harness(installLatencyObserver);over.arm();over.input();
  over.deliver(Array.from({length:12001},()=>over.event()));
  const overflow=await over.finish();
  assert.equal(overflow.invalidReason,'measurement-buffer-overflow');
  assert.equal(overflow.collection.overflow.event,1);assert.equal(overflow.collection.storedEvents,12000);
  const worker=await readFile(new URL('./exploration-ui-measurement/worker.mjs',import.meta.url),'utf8');
  const start=worker.indexOf('function resultFor('),end=worker.indexOf('async function sample(',start);
  assert.ok(start>=0&&end>start);
  const percentile=(values,p)=>values.length?values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1]:null;
  const resultFor=new Function('samples','percentile',worker.slice(start,end)+'\nreturn resultFor;')(1,percentile);
  assert.equal(resultFor('overflow',[{...overflow,usage:'warm'}]).acceptance,'invalid-state');
  const {invalidReason,...withoutOverflow}=overflow;
  assert.equal(resultFor('control',[{...withoutOverflow,usage:'warm'}]).acceptance,'pass');

  stage='same-entry-components';
  const parts=harness(installLatencyObserver);parts.arm();parts.input();
  parts.deliver([
    parts.event({name:'pointerdown',startTime:101,processingStart:103,processingEnd:104,duration:40}),
    parts.event({name:'click',startTime:111,processingStart:112,processingEnd:115,duration:32}),
  ]);
  const group=(await parts.finish()).interactions[0];
  assert.deepEqual([group.inputDelay,group.processing,group.presentation,group.duration],[2,1,37,40]);
  assert.equal(group.inputDelay+group.processing+group.presentation,group.duration);
  assert.equal(group.groupSpan.lastProcessingEnd-group.groupSpan.firstProcessingStart,12);
  assert.equal(group.groupSpan.latestPaintEstimate-group.groupSpan.firstEventStart,42);
  assert.equal(group.events.length,2);

  let legacyReproduced=null;
  if(process.argv[2]) {
    stage='legacy-reproduction';
    const {installLatencyObserver:legacy}=await import(pathToFileURL(process.argv[2]).href);
    const old=harness(legacy);old.deliver(outside);old.arm();old.input();old.deliver([old.event()]);
    const missing=await old.finish();legacyReproduced=missing.semanticReached&&missing.interactions.length===0;
    assert.equal(legacyReproduced,true);
  }
  process.stdout.write(JSON.stringify({cpuOnly:true,passed:4,legacyReproduced,browserLaunched:false})+'\n');
}
main().catch(()=>{process.stderr.write(`Observer CPU regression failed at ${stage}.\n`);process.exitCode=1;});
