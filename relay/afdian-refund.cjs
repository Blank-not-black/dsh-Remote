'use strict'
// Local operator only. Never initiates a financial transaction.
// Input on stdin avoids placing customer order numbers in process listings.
const fs=require('node:fs')
const {Registry}=require('./registry.cjs')
const {settleRefund,tradeNumber}=require('./afdian-orders.cjs')

function apply(file,cmd) {
  const {trade,units,action}=cmd
  if(!file||!tradeNumber(trade))throw Error('INVALID_INPUT')
  const registry=new Registry(file)
  if(action==='inspect'){
    const order=registry.read().afdian?.orders.find(o=>o.trade===trade)
    if(!order)throw Error('ORDER_NOT_FOUND')
    return order.units.map((u,i)=>({unit:i+1,status:u.status,start:u.start,end:u.end}))
  }
  return settleRefund(registry,trade,units,action)
}
if(require.main===module){
  try{
    const result=apply(process.argv[2],JSON.parse(fs.readFileSync(0,'utf8')))
    process.stdout.write(JSON.stringify(result)+'\n')
  }catch(e){
    console.error(/^[A-Z_]+$/.test(e.message)?e.message:'INVALID_INPUT_OR_STATE')
    process.exitCode=1
  }
}
module.exports={apply}
