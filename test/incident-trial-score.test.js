import assert from "node:assert/strict";
import {test} from "node:test";
import {evaluateSource,scoreTrial} from "../scripts/score-incident-trial.js";

const source={commit:"a".repeat(40),path:"src/helper.js",line:9};
const wrong={...source,line:3};
const report={capMs:600,setupMs:10,timedOut:false,claims:[
  {atMs:33,source:wrong,verified:true},
  {atMs:45,source,verified:true},
  {atMs:46,source,verified:true},
],reportedFix:"passed"};

test("scores the first exact Git source and counts wrong earlier verified claims",()=>{
  assert.deepEqual(evaluateSource(source,report,"passed"),{version:1,setupMs:10,timedOut:false,source:"correct",
    firstCorrectMs:45,sourceFalsePositives:1,independentProof:"passed",fixFalsePositive:false});
  const noSource=evaluateSource(source,{...report,claims:[report.claims[0]],timedOut:true},"unverified");
  assert.equal(noSource.source,"unresolved");
  assert.equal(noSource.timedOut,true);
  assert.equal(noSource.firstCorrectMs,null);
  assert.equal(noSource.fixFalsePositive,true);
});
test("unprovable controls stay unverified and malformed measurements are refused",async()=>{
  const control=await scoreTrial({badRevision:source.commit,source:null,case:null},report,[],[]);
  assert.equal(control.source,"unverified");
  assert.equal(control.sourceFalsePositives,3);
  assert.equal(control.fixFalsePositive,true);
  assert.throws(()=>evaluateSource(source,{...report,capMs:40},"passed"),/Invalid/);
  assert.throws(()=>evaluateSource(source,{...report,claims:[...report.claims,{atMs:31,source,verified:false}]},"passed"),/Invalid/);
  await assert.rejects(()=>scoreTrial({badRevision:"b".repeat(40),source,case:null},report,[],[]),/held-back/);
});
