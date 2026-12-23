import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { typeProject, dependencyGraph, affectedConsumers } from '../.hub/project-config.mjs'
import { migrationChecks } from '../.hub/migrations.mjs'
import { assessRisk, combineReviews, readiness } from '../.hub/evidence.mjs'
import { parseStatus, sessionChanges } from '../.hub/session.mjs'
import { rehearsalPlan } from '../.hub/rehearse.mjs'
import { editHints } from '../.hub/profiles.mjs'
import { validateConfig } from '../.hub/wizard.mjs'

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-improve-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,value)=>{const file=join(root,path);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file}
  return {root,put}
}
test('CI type configuration is parsed without executing scripts and unsafe overrides fail',t=>{
  const {root,put}=fixture(t)
  put('package.json',{scripts:{'type-check':'node ./node_modules/typescript/bin/tsc --noEmit -p tsconfig.typecheck.json'}})
  put('tsconfig.typecheck.json',{})
  assert.deepEqual(typeProject(root),{project:'tsconfig.typecheck.json',uncertain:false})
  put('package.json',{scripts:{typecheck:'tsc -p tsconfig.typecheck.json && echo unsafe'}})
  assert.equal(typeProject(root).uncertain,true)
  assert.equal(typeProject(root,'../../secrets.json').uncertain,true)
  assert.throws(()=>validateConfig({typeProjects:{app:'../../bad.json'}}))
  validateConfig({criticalPaths:['api/auth'],typeProjects:{app:'tsconfig.typecheck.json'}})
})
test('local consumers resolve across references and file links without traversing unrelated projects',t=>{
  const {root,put}=fixture(t)
  put('shared/package.json',{name:'@sample/shared'})
  put('app/package.json',{dependencies:{'@sample/shared':'file:../shared'}})
  put('app/tsconfig.json',{references:[{path:'../shared'}]})
  put('other/package.json',{})
  const graph=dependencyGraph(root,['shared','app','other'].map(path=>({path,keys:['node']})))
  assert.equal(graph.edges.length,1)
  assert.deepEqual(affectedConsumers(graph,['shared']).consumers,['app'])
  graph.edges.push({provider:'app',consumer:'shared'})
  assert.deepEqual(affectedConsumers(graph,['shared']).consumers,['app'])
  assert.equal(affectedConsumers(graph,['shared'],0).incomplete,true)
})
test('migration journal errors fail while unexecuted SQL never passes as a full rehearsal',t=>{
  const {root,put}=fixture(t)
  const file=put('data/migrations/0000_init.sql','CREATE TABLE sample(id int);')
  put('data/migrations/meta/_journal.json',{entries:[{idx:0,tag:'missing',when:1}]})
  assert.ok(migrationChecks(file).some(r=>r.status==='FAIL'))
  put('data/migrations/meta/_journal.json',{entries:[{idx:0,tag:'0000_init',when:1}]})
  const result=migrationChecks(file)
  assert.ok(result.some(r=>r.status==='OK'))
  assert.ok(result.some(r=>r.status==='SKIP' && r.label.includes('rehearsal')))
})
test('session status handles staged renames, untracked files and repeated edits',()=>{
  assert.deepEqual(parseStatus('R  next.ts\0old.ts\0?? new.ts\0'),['next.ts','old.ts','new.ts'])
  assert.deepEqual(sessionChanges({old:'same',mine:'before'},{old:'same',mine:'after',removed:'deleted'}),['mine','removed'])
})
test('reviews preserve provenance, reject unknown outcomes and never retain source excerpts',()=>{
  const f={location:'app.ts:2',cause:'missing-guard',state:'confirmed',snippet:'PRIVATE_CANARY'}
  const combined=combineReviews([{source:'semgrep',status:'FAIL',findings:[f]},{source:'cloudflare',status:'FAIL',findings:[f]}])
  assert.equal(combined.findings.length,1)
  assert.deepEqual(combined.findings[0].sources,['semgrep','cloudflare'])
  assert.ok(!JSON.stringify(combined).includes('PRIVATE_CANARY'))
  assert.ok(combined.outcomes.some(o=>o.source==='gstack' && o.status==='SKIP'))
  assert.throws(()=>combineReviews([{source:'unknown',status:'OK'}]))
})
test('risk and readiness distinguish missing evidence from success',()=>{
  const checks={lines:['OK'],failed:false,incomplete:false}
  const reviews=combineReviews([{source:'cloudflare',status:'OK'},{source:'gstack',status:'OK'}])
  assert.equal(readiness(checks,assessRisk(['app/view.ts']),reviews).ready,true)
  assert.equal(readiness(checks,assessRisk(['app/migrations/0001.sql']),reviews).ready,false)
  assert.equal(assessRisk(['gateway/handler.ts'],['gateway']).level,'Red')
  assert.equal(readiness({...checks,incomplete:true},assessRisk([]),reviews).ready,false)
})
test('SQL fixtures are confined and reject psql host commands',t=>{
  const {root,put}=fixture(t), fields=['baseline','upgrade','seed','assertions','legacy','lock']
  put('ok.sql','SELECT 1;')
  const plan=Object.fromEntries(fields.map(k=>[k,'ok.sql']))
  assert.equal(Object.keys(rehearsalPlan(root,plan)).length,6)
  put('bad.sql','\\! echo unsafe')
  assert.throws(()=>rehearsalPlan(root,{...plan,upgrade:'bad.sql'}))
  assert.throws(()=>rehearsalPlan(root,{...plan,legacy:'../outside.sql'}))
})
test('SQL inside Next.js activates backend safety and auth activates threat review',()=>{
  assert.ok(editHints('data/migrations/0001.sql',['nextjs','frontend'],'').some(s=>s.includes('backend-change-safety')))
  assert.ok(editHints('api/auth/route.ts',['nextjs'],'').some(s=>s.includes('security-threat-model')))
})
