const fs=require('fs');const dir='audit-reports/learning-real-and-visual-20261217/implementation-20261217/overnight-semantic-eval/';
const a=JSON.parse(fs.readFileSync(dir+'analysis.json','utf8'));const pj=JSON.parse(fs.readFileSync(dir+'judge-pairwise.json','utf8'));
const primary=['grok-4.7','agnes-3.0-flash'];
for(const u of a.gate.perUnit){
  const calls=pj.calls.filter(c=>c.unitId===u.unitId&&c.success&&primary.includes(c.judge));
  const tally=(id)=>{const t={valuable:0,duplicate:0,stale:0,unsupported:0,low_value:0};let n=0;for(const c of calls){const l=c.parsed.poolLabels[id]&&c.parsed.poolLabels[id].label;if(l&&t[l]!==undefined){t[l]++;n++;}}return {n,t};};
  if(u.addedVsField.length||u.removedVsField.length){console.log('##',u.unitId,'field',u.fieldSize,'->gateS1',u.sample1.kept.length);
    for(const x of u.addedVsField){const r=tally(x.candidateId);console.log('  ADD',JSON.stringify(r.t),'|',x.label.slice(0,40));}
    for(const x of u.removedVsField){const r=tally(x.candidateId);console.log('  REM',JSON.stringify(r.t),'|',x.label.slice(0,40));}
  }
  // field items non-valuable tally
  const fieldNon=[]; for(const id of u.fieldIds){const r=tally(id); const nonVal=r.n-r.t.valuable; if(nonVal>r.n/2) fieldNon.push({label:(u.labelVotes.find(c=>c.candidateId===id)||{}).label,t:r.t});}
  if(fieldNon.length) console.log('  FIELD_NONVALUABLE_MAJ:',JSON.stringify(fieldNon.map(x=>({l:x.label.slice(0,30),t:x.t}))));
}
// aggregate added valuable rate
let addTot=0,addVal=0,remTot=0,remVal=0; for(const u of a.gate.perUnit){const calls=pj.calls.filter(c=>c.unitId===u.unitId&&c.success&&primary.includes(c.judge)); const isVal=(id)=>calls.filter(c=>c.parsed.poolLabels[id]&&c.parsed.poolLabels[id].label==='valuable').length; for(const x of u.addedVsField){addTot++; if(isVal(x.candidateId)>calls.length/2) addVal++;} for(const x of u.removedVsField){remTot++; if(isVal(x.candidateId)>calls.length/2) remVal++;}}
console.log('ADDED majority-valuable',addVal,'/',addTot,'REMOVED majority-valuable',remVal,'/',remTot);
process.exit(0);
