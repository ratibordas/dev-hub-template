import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { migrationChecks, migrationPath } from '../.hub/migrations.mjs'
import { typeProject, dependencyGraph } from '../.hub/project-config.mjs'
import { parseStatus, sessionChanges, changeSnapshot, sessionState, saveSession, lockSession } from '../.hub/session.mjs'

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-review-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,value)=>{const file=join(root,path);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file}
  return {root,put}
}
test('Windows migration paths and deleted migration journals retain coverage',t=>{
  assert.equal(migrationPath(String.raw`C:\work\web\drizzle\0001.sql`),true)
  assert.equal(migrationPath(String.raw`C:\work\web\drizzle\meta\_journal.json`),true)
  const {root,put}=fixture(t)
  put('drizzle/meta/_journal.json',{entries:[{idx:0,tag:'0001',when:1}]})
  assert.ok(migrationChecks(join(root,'drizzle/0001.sql')).some(r=>r.status==='FAIL'))
  put('drizzle/meta/_journal.json',{entries:[null]})
  assert.ok(migrationChecks(join(root,'drizzle/0001.sql')).some(r=>r.status==='FAIL'))
})
test('JSONC configuration and semver workspace consumers are discovered',t=>{
  const {root,put}=fixture(t)
  put('package.json',{workspaces:['packages/*']})
  put('packages/lib/package.json',{name:'@sample/lib',version:'1.0.0'})
  put('packages/app/package.json',{dependencies:{'@sample/lib':'^1.0.0'},scripts:{typecheck:'tsc -p tsconfig.json'}})
  put('packages/app/tsconfig.json','{ // note\n "references":[{"path":"../lib"}], "compilerOptions":{"paths":{"sample":["../lib/src"]}}, }')
  const graph=dependencyGraph(root,['.','packages/lib','packages/app'].map(path=>({path,keys:['node']})))
  assert.ok(graph.edges.some(e=>e.provider==='packages/lib'&&e.consumer==='packages/app'))
  assert.equal(typeProject(join(root,'packages/app')).project,'tsconfig.json')
})
test('subproject snapshots filter sibling edits and retain restored baseline files',t=>{
  const {root,put}=fixture(t),mine=put('app/source.ts','restored'),foreign=put('other/source.ts','foreign')
  const git=(_bin,args)=>({status:0,stdout:args.includes('rev-parse')?root:' M app/source.ts\0 M other/source.ts\0'})
  const result=changeSnapshot(root,{projects:['app']},[{path:'app',keys:['node']}],git)
  assert.ok(result.snapshot[mine]);assert.ok(!result.snapshot[foreign])
  const cleanGit=(_bin,args)=>({status:0,stdout:args.includes('rev-parse')?root:''})
  const restored=changeSnapshot(root,{projects:['app']},[],cleanGit,{[mine]:'before'})
  assert.deepEqual(sessionChanges({[mine]:'before'},restored.snapshot),[mine])
  const failure=(_bin,args)=>args.includes('rev-parse')?{status:0,stdout:root}:{status:1,stdout:''}
  assert.ok(changeSnapshot(root,{projects:['app']},[],failure).warnings.length)
})
test('private session files replace expired data atomically and serialize writers',t=>{
  const {root}=fixture(t),event={session_id:'test-'+process.pid+'-'+Date.now()}
  const state=sessionState(root,event)
  t.after(()=>rmSync(state.file,{force:true}))
  const unlock=lockSession(root,event)
  assert.throws(()=>lockSession(root,event))
  saveSession(state,{baseline:{},checked:{},warnings:[]})
  saveSession({file:state.file,data:null},{baseline:{},checked:{},warnings:[],expiredReplaced:true})
  assert.equal(sessionState(root,event).data.expiredReplaced,true)
  unlock()
  lockSession(root,event)()
})

test('stale-lock recovery never deletes a replacement lock',t=>{
  const {root}=fixture(t),event={session_id:'dead-'+process.pid+'-'+Date.now()}
  const state=sessionState(root,event), base=state.file+'.lock'
  const deadPid=spawnSync(process.execPath,['-e','console.log(process.pid)'],{encoding:'utf8'}).stdout.trim()
  writeFileSync(base,deadPid,{mode:0o600})
  t.after(()=>rmSync(base,{force:true}))
  const unlock=lockSession(root,event)
  assert.throws(()=>lockSession(root,event))
  unlock()
  lockSession(root,event)()
})
