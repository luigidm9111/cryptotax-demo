import { NextRequest,NextResponse } from 'next/server'
import { client } from '@/lib/db'
import { derivedAdmin,adminCalculator } from '@/lib/precompute-admin'
import { readDerivedResponse,registerDerivedBuilder } from '@/lib/derived-response'
registerDerivedBuilder('admin-stats',adminCalculator(async()=> {
  const r=(await client.execute('SELECT (SELECT COUNT(*) FROM users),(SELECT COUNT(*) FROM transactions),(SELECT COUNT(*) FROM wallets)')).rows[0]
  return NextResponse.json({totalUsers:Number(r[0]),totalTransactions:Number(r[1]),totalWallets:Number(r[2])})
}))
export async function GET(req:NextRequest) {
  const admin=await derivedAdmin()
  if(admin instanceof NextResponse) return admin
  return readDerivedResponse('admin-stats',admin.id,req.nextUrl.searchParams)
}
