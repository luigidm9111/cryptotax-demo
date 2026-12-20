'use client'
import { useCallback,useEffect,useState } from 'react'
type SnapshotState<T>={url:string|null,data:T|null,status:'pending'|'ready'|'error',updating:boolean,syncIncomplete?:boolean,error:string}
export function useSnapshot<T>(url:string|null) {
  const [nonce,setNonce]=useState(0)
  const [state,setState]=useState<SnapshotState<T>>({url,data:null,status:'pending',updating:false,error:''})
  const refresh=useCallback(()=>setNonce(n=>n+1),[])
  useEffect(()=>{
    const abort=new AbortController()
    let timer:ReturnType<typeof setTimeout>
    if(!url) return ()=>abort.abort()
    setState(old=>old.url===url?old:{url,data:null,status:'pending',updating:false,error:''})
    const load=async()=>{
      try {
        const response=await fetch(url,{signal:abort.signal,cache:'no-store'})
        if(abort.signal.aborted) return
        if(response.status===503) {
          setState(old=>({...old,url,status:old.data?'ready':'pending',updating:true,error:''}))
          timer=setTimeout(load,Math.min(60000,Math.max(1000,Number(response.headers.get('retry-after')??10)*1000)))
          return
        }
        if([401,403,404].includes(response.status)) {
          setState({url,data:null,status:'error',updating:false,error:`Fotografia non disponibile (HTTP ${response.status})`})
          return
        }
        if(!response.ok) throw new Error(`Fotografia non disponibile (HTTP ${response.status})`)
        const data=await response.json() as T
        if(abort.signal.aborted) return
        const updating=response.headers.get('x-snapshot-updating')==='true'
        setState({url,data,status:'ready',updating,syncIncomplete:response.headers.get('x-sync-incomplete')==='true',error:''})
        if(updating) timer=setTimeout(load,10000)
      } catch(error) {
        if(abort.signal.aborted) return
        setState(old=>({...old,status:old.data?'ready':'error',updating:!!old.data,error:error instanceof Error?error.message:'Fotografia non disponibile'}))
        timer=setTimeout(load,10000)
      }
    }
    void load()
    return ()=>{abort.abort();clearTimeout(timer)}
  },[url,nonce])
  // Never label a previous year/filter result as the newly requested selection.
  const value=state.url===url?state:{url,data:null,status:'pending' as const,updating:false,error:''}
  return {...value,refresh}
}
