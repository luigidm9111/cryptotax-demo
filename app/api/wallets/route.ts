import { NextRequest, NextResponse } from 'next/server'
import { requireUserOr401 } from '@/lib/api-auth'
import { buildWalletResponse, POST as createWallet, PATCH as updateWallet } from '@/lib/wallet-response'
import { readDerivedResponse, registerDerivedBuilder } from '@/lib/derived-response'
import { groupWalletCards,logicalWalletKey } from '@/lib/logical-wallets.mjs'
registerDerivedBuilder('wallets', async (req, userId) => {
  const response=await buildWalletResponse(userId,req.nextUrl.searchParams)
  if(!response.ok) return response
  const records=await response.json() as {id:number;archived:boolean;[key:string]:any}[]
  const activeKeys=new Set(records.filter((r:{archived:boolean})=>!r.archived).map(r=>logicalWalletKey(r,userId)))
  const visible=records.filter((r:{archived:boolean})=>!r.archived||!activeKeys.has(logicalWalletKey(r,userId)))
  return NextResponse.json(groupWalletCards(visible,userId).map(group=> {
    const members=records.filter(r=>logicalWalletKey(r,userId)===group.logicalId)
    return {...group,chain:group.chains.length>1?'multi':group.chain,memberIds:members.map((r:{id:number})=>r.id),members}
  }))
})
export async function GET(req: NextRequest) {
  const user = await requireUserOr401(req)
  if (!user || user instanceof NextResponse) return user ?? NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
  return readDerivedResponse('wallets', user.id, req.nextUrl.searchParams)
}
export const POST = createWallet
export const PATCH = updateWallet
