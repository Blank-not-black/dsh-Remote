'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {term,price,plan,allocate,refundInfo}=require('../examples/relay-hosts/periods.js')
const now=Date.UTC(2026,11,26)
const fresh=(n=3)=>({hosts:['desk','lap'].map(id=>({id,periods:[]})),codes:Array.from({length:n},(_,i)=>({id:'c'+i,paid:price}))})
const pick=(a,b=0)=>new Map([['desk',a],['lap',b]])
test('multiple periods bind immediately and run consecutively for 93 days, even across months',()=>{
 const account=allocate(fresh(4),pick(3),now)
 assert.equal(account.hosts[0].periods.at(-1).end,now+93*86400000)
 assert.equal(account.codes.length,1)
 assert.equal(plan(account,pick(0),now+term-1).rows[0].capacity,0)
 assert.throws(()=>allocate(account,pick(1),now+term-1))
 assert.equal(allocate(account,pick(1),now+term).hosts[0].periods.at(-1).end,now+4*term)
})
test('periods are spent once across hosts and outstanding units reduce the quote',()=>{
 const account=allocate(fresh(),pick(1,1),now)
 const offer=plan(account,pick(2,1),now+1)
 assert.deepEqual([offer.total,offer.needed,offer.cents],[3,2,1776])
 assert.equal(offer.rows[1].start,now+term)
 assert.throws(()=>allocate(account,pick(2,1),now))
 assert.equal(allocate(account,pick(0,1),now+2*term).hosts[1].periods.at(-1).start,now+2*term)
 assert.equal(account.codes.length,1)
})
test('pending codes stay intact when a host disappears, is duplicated, or a code was already spent',()=>{
 const account=fresh()
 for(const count of [-1,1.5,4,NaN])assert.throws(()=>plan(account,pick(count),now))
 assert.throws(()=>allocate(account,new Map([['old',1]]),now))
 const copy=structuredClone(account);copy.hosts[1].id='desk'
 assert.throws(()=>allocate(copy,pick(1),now))
 account.codes[1].id='c0'
 assert.throws(()=>allocate(account,pick(1,1),now))
 assert.equal(account.hosts[0].periods.length,0)
})
test('closure blocks new bindings, honors all scheduled terms, and refunds unused codes at their actual price',()=>{
 const input=fresh()
 input.codes[2].paid=666
 const account=allocate(input,pick(2),now)
 account.closed=true
 assert.throws(()=>allocate(account,pick(1),now),/停止新激活/)
 assert.deepEqual(refundInfo(account),{count:1,cents:666,lastEnd:now+2*term})
 assert.equal(account.hosts[0].periods[1].start,now+term)
 assert.equal(refundInfo(fresh(3)).cents,2664)
})
