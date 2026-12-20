import { NextResponse } from 'next/server'
import { client } from '@/lib/db'
import { groupWalletSeries, timelineChartData } from './logical-wallets.mjs'
// Presentation projection after the unchanged financial/dedup calculator.
export async function logicalTimeline(response: Response, userId: number) {
  if (!response.ok) return response
  const data = await response.json()
  const rows = (await client.execute({sql:'SELECT id,name,address,chain,type,user_id FROM wallets WHERE user_id=?',args:[userId]})).rows
  const wallets = rows.map(r=>({id:Number(r[0]),name:String(r[1]),address:r[2],chain:String(r[3]),type:String(r[4]),user_id:Number(r[5])}))
  data.perWallet=groupWalletSeries(data.perWallet ?? [], wallets, userId)
  data.chartData=timelineChartData(data)
  data.yearTotalEur=data.chartData.at(-1)?.Totale ?? 0
  return NextResponse.json(data)
}
