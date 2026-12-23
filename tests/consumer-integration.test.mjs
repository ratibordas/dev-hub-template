import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkFiles } from '../.hub/checks.mjs'

test('a real compiler detects a breaking shared type in a hoisted consumer', {skip:!process.env.TEST_TYPESCRIPT_DIR || process.platform==='win32'}, async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-consumer-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,content)=>{const file=join(root,path);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,typeof content==='string'?content:JSON.stringify(content));return file}
  cpSync(process.env.TEST_TYPESCRIPT_DIR,join(root,'node_modules/typescript'),{recursive:true})
  chmodSync(put('node_modules/.bin/tsc',"#!/usr/bin/env node\nrequire('../typescript/lib/tsc.js')\n"),0o755)
  put('package.json',{workspaces:['lib','app']})
  put('lib/package.json',{name:'@sample/lib'})
  put('lib/tsconfig.json',{compilerOptions:{noEmit:true}})
  const source=put('lib/index.ts','export type Id = string')
  put('app/package.json',{dependencies:{'@sample/lib':'file:../lib'}})
  put('app/tsconfig.json',{compilerOptions:{noEmit:true,paths:{'@sample/lib':['../lib/index.ts']}}})
  put('app/index.ts',"import type {Id} from '@sample/lib'; const id:Id='safe';")
  const byDirectory=new Map(['.','lib','app'].map(p=>[join(root,p),['node','typescript']]))
  const config={projects:['.'],checks:{lint:false,types:true,tests:false,gitleaks:false,semgrep:false}}
  const before=await checkFiles(root,[source],byDirectory,config)
  assert.equal(before.failed,false,JSON.stringify(before.lines))
  put('lib/index.ts','export type Id = number')
  const after=await checkFiles(root,[source],byDirectory,config)
  assert.ok(after.lines.some(line=>line.startsWith('app · FAIL · tsc') && line.includes('TS2322')),JSON.stringify(after.lines))
})
