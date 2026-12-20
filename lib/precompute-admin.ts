import { NextResponse } from 'next/server'
import { requireAdmin } from './auth'
import { client } from './db'
import type { DerivedBuilder } from './derived-response'
export async function derivedAdmin() {
  try { return await requireAdmin() }
  catch(error) { return NextResponse.json({error:'Permesso negato'},{status:error instanceof Error&&error.message==='UNAUTHORIZED'?401:403}) }
}
// Explicit worker authorization, not a fake request/session. Cached admin data
// is generated only for a currently authorized admin; GET rechecks live auth.
export function adminCalculator(calculate:DerivedBuilder):DerivedBuilder {
  return async(req,userId)=> {
    const row=(await client.execute({sql:'SELECT role FROM users WHERE id=?',args:[userId]})).rows[0]
    if(row?.[0]!=='admin') return NextResponse.json({error:'Permesso negato'},{status:403})
    return calculate(req,userId)
  }
}
