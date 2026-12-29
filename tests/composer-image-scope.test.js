'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8')
const start=source.indexOf('async function captureComposerImage(')
for(const native of [false,true])test('image picker captures the owning conversation before opening, native='+native,async()=>{
  const state={current:'same',history:{}},images=[],pending=[]
  let generation=0
  const input={files:['photo'],cloneNode(){return {...this}},replaceWith(){},click(){pending.push(()=>this.onchange({target:this}))}}
  const c={state,$:()=>input,CAP:{isNativePlatform:()=>native,Plugins:{Camera:{
    getPhoto:()=>new Promise(resolve=>pending.push(()=>resolve({dataUrl:'photo'})))
  }}},dataUrlToFile:v=>v,addComposerImages:files=>images.push(...files),toast(){},t:s=>s,
    captureConnection(){const old=generation;return {valid:()=>old===generation}}}
  vm.runInNewContext(source.slice(start,source.indexOf('\n}',start)+2),c)
  for(const change of ['host','reopen','none']){
    const done=c.captureComposerImage('PHOTOS')
    if(change==='host')generation++
    if(change==='reopen')state.history={}
    pending.shift()()
    await done
    assert.deepEqual(images,change==='none'?['photo']:[])
  }
})
