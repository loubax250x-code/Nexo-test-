#!/bin/bash
# itère la calibration (amortie) : ./tools/iterate.sh N années
for i in $(seq 1 ${1:-3}); do
  out=$(node tools/calibrate.js ${2:-80} $((1000+i*17)))
  echo "$out" | head -14 | tail -13
  node -e "
const fs=require('fs');const out=process.argv[1];
const g=k=>JSON.parse(out.split('\n').find(l=>l.includes('CAL.'+k)).split('=')[1]);
let s=fs.readFileSync('js/climate.js','utf8');
for(const k of ['t1080','t700','p']){const re=new RegExp(k+': \\\\[([^\\\\]]*)\\\\]');const old=JSON.parse('['+s.match(re)[1]+']');const sug=g(k);
const nw=old.map((o,i)=>+(o+0.6*(sug[i]-o)).toFixed(k==='p'?3:2));s=s.replace(re,k+': '+JSON.stringify(nw).replace(/,/g,', '));}
fs.writeFileSync('js/climate.js',s);" "$out"
done
grep -A3 "export const CAL" js/climate.js
