'use client'
export default function SnapshotNotice({error='',updating=false,syncIncomplete=false}:{error?:string,updating?:boolean,syncIncomplete?:boolean}) {
  return <p role="status" className="rounded-lg border border-[#252d3d] bg-[#161b27] px-4 py-3 text-sm text-[#94a3b8]">
    {error|| (syncIncomplete?'Sincronizzazione non completata: dati della fotografia salvata, non di un ciclo full-sync completo.':updating?'Aggiornamento in background; è visibile l’ultima fotografia salvata.':'Fotografia in preparazione in background. Puoi continuare a navigare.')}
  </p>
}
